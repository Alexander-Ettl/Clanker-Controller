(() => {
  'use strict';

  const CAD_3D_EXTS = new Set(['stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'fbx', 'usd', 'usda', 'usdc', 'usdz', 'vrm', 'tscn', 'escn', 'unity', 'prefab', 'off', 'amf', 'blend', 'splat', 'spz', 'gcode', 'gco', 'nc', 'ngc', 'cnc', 'tap']);
  const GERBER_EXTS = new Set(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr']);
  const EXCELLON_EXTS = new Set(['drl', 'xln']);
  const CPL_EXTS = new Set(['pos']);
  const GCODE_EXTS = new Set(['gcode', 'gco', 'nc', 'ngc', 'cnc', 'tap']);
  const CAD_2D_EXTS = new Set(['dxf', 'dwg', ...GERBER_EXTS, ...EXCELLON_EXTS, ...CPL_EXTS]);
  const CAD_EXTS = new Set([...CAD_3D_EXTS, ...CAD_2D_EXTS]);

  const PART_PALETTE = [
    '#cfd5de', '#55606e', '#d8b686', '#7b96aa', '#c97e56',
    '#8ea690', '#a69bb8', '#8ab3b0', '#cfa072', '#9aa3b2',
  ];

  const ACI_COLORS = {
    1: '#ff5252', 2: '#ffd740', 3: '#69f0ae', 4: '#40c4ff',
    5: '#536dfe', 6: '#e040fb', 7: '#e2e8f0', 8: '#94a3b8', 9: '#cbd5e1',
    30: '#ff9e64', 40: '#f6c16a', 90: '#4ade80', 140: '#38bdf8', 210: '#c084fc',
  };

  const ACI_GRAYS = ['#333333', '#505050', '#696969', '#828282', '#bebebe', '#ffffff'];
  function resolveAciColor(aci) {
    const idx = Math.abs(aci | 0);
    if (idx < 1 || idx > 255) return null;
    if (ACI_COLORS[idx]) return ACI_COLORS[idx];
    if (idx >= 250) return ACI_GRAYS[idx - 250];
    const hueIdx = Math.floor((idx - 10) / 10);
    const sub = (idx - 10) % 10;
    const valRow = Math.floor(sub / 2);
    const pastel = sub % 2 === 1;
    const h = (hueIdx * 15) % 360;
    const vTable = [1.0, 0.74, 0.56, 0.42, 0.28];
    const v = vTable[valRow];
    const s = pastel ? 0.48 : 0.92;
    const c = v * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return rgbHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
  }

  function resolveTrueColor(raw) {
    const n = Number(raw);
    if (!Number.isFinite(n) || n < 0) return null;
    const v = Math.round(n) & 0xffffff;
    return rgbHex((v >> 16) & 255, (v >> 8) & 255, v & 255);
  }

  function extOf(name) {
    const m = /\.([a-z0-9]+)$/i.exec(String(name || '').trim());
    return m ? m[1].toLowerCase() : '';
  }

  function isCadExt(ext) {
    return CAD_EXTS.has(String(ext || '').replace(/^\./, '').toLowerCase());
  }

  function formatLabel(ext) {
    const e = String(ext || '').replace(/^\./, '').toLowerCase();
    if (e === 'stp' || e === 'step') return 'STEP';
    if (e === 'igs' || e === 'iges') return 'IGES';
    if (e === 'gltf' || e === 'glb') return e.toUpperCase();
    if (e === 'blend') return 'BLEND';
    if (e === 'splat' || e === 'spz') return 'SPLAT';
    if (GCODE_EXTS.has(e)) return 'GCODE';
    if (e === 'gtp' || e === 'gbp') return 'PASTE';
    if (e === 'gko' || e === 'gm1' || e === 'gm2') return 'OUTLINE';
    if (e === 'gto' || e === 'gbo') return 'SILK';
    if (e === 'gts' || e === 'gbs') return 'MASK';
    if (GERBER_EXTS.has(e)) return 'GERBER';
    if (EXCELLON_EXTS.has(e)) return 'DRILL';
    if (CPL_EXTS.has(e)) return 'CPL';
    return e.toUpperCase() || 'CAD';
  }

  function partColor(index) {
    return PART_PALETTE[Math.abs(index) % PART_PALETTE.length];
  }

  function rgbHex(r, g, b) {
    const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${c(r)}${c(g)}${c(b)}`;
  }

  function emptyBounds() {
    return { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity] };
  }

  function expandBounds(b, x, y, z) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    if (x < b.min[0]) b.min[0] = x;
    if (y < b.min[1]) b.min[1] = y;
    if (z < b.min[2]) b.min[2] = z;
    if (x > b.max[0]) b.max[0] = x;
    if (y > b.max[1]) b.max[1] = y;
    if (z > b.max[2]) b.max[2] = z;
  }

  function finalizeBounds(b) {
    if (!Number.isFinite(b.min[0])) {
      return { min: [0, 0, 0], max: [1, 1, 1], center: [0.5, 0.5, 0.5], size: [1, 1, 1], radius: 0.87 };
    }
    const size = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
    const center = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
    const radius = Math.max(1e-4, Math.hypot(size[0], size[1], size[2]) / 2);
    return { min: b.min, max: b.max, center, size, radius };
  }

  function faceNormal(ax, ay, az, bx, by, bz, cx, cy, cz) {
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) { nx /= len; ny /= len; nz /= len; }
    else { nx = 0; ny = 0; nz = 1; }
    return [nx, ny, nz];
  }

  const SOURCE_PROGRAM_RULES = [
    { id: 'solidcraft', label: 'SolidCraft', category: 'CAD', defaultUpAxis: 'z', exts: ['sc', 'solidcraft'], note: 'Z-up (XY ground plane)', re: /\bsolidcraft\b/i },
    { id: 'solidworks', label: 'SOLIDWORKS', category: 'CAD', defaultUpAxis: 'y', exts: ['sldprt', 'sldasm'], note: 'Y-up default (Z-up templates added in 2025+)', re: /\bsolidworks\b/i },
    { id: 'fusion', label: 'Autodesk Fusion', category: 'CAD', defaultUpAxis: 'z', exts: ['f3d', 'f3z'], note: 'Z-up default (Y-up optional in Preferences)', re: /\b(?:autodesk\s+fusion|fusion\s*360|fusion360)\b/i },
    { id: 'freecad', label: 'FreeCAD', category: 'CAD', defaultUpAxis: 'z', exts: ['fcstd'], note: 'Z-up (XY ground plane)', re: /\bfreecad\b/i },
    { id: 'onshape', label: 'Onshape', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (Top = XY plane)', re: /\bonshape\b/i },
    { id: 'inventor', label: 'Autodesk Inventor', category: 'CAD', defaultUpAxis: 'y', exts: ['ipt', 'iam'], note: 'Y-up absolute origin', re: /\b(?:autodesk\s+inventor|inventor)\b/i },
    { id: 'creo', label: 'PTC Creo', category: 'CAD', defaultUpAxis: 'y', exts: ['prt', 'asm'], note: 'Y-up (PRT_DEF_CSYS)', re: /\b(?:ptc\s+creo|creo\s+parametric|pro\/engineer|pro\/e|\bcreo\b)\b/i },
    { id: 'catia', label: 'CATIA', category: 'CAD', defaultUpAxis: 'z', exts: ['catpart', 'catproduct'], note: 'Z-up (V5 & 3DEXPERIENCE)', re: /\b(?:catia|dassault\s+syst)\b/i },
    { id: 'siemens-nx', label: 'Siemens NX', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (Absolute Coordinate System)', re: /\b(?:siemens\s+nx|unigraphics|\bnx\s+\d)\b/i },
    { id: 'solid-edge', label: 'Solid Edge', category: 'CAD', defaultUpAxis: 'y', exts: ['par', 'psm'], note: 'Y-up mechanical standard', re: /\bsolid\s*edge\b/i },
    { id: 'rhino', label: 'Rhino 3D', category: 'CAD', defaultUpAxis: 'z', exts: ['3dm'], note: 'Z-up (World XY plane)', re: /\b(?:rhinoceros|rhino\s*3d|mcneel|rhino)\b/i },
    { id: 'autocad', label: 'AutoCAD', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (WCS XY plan)', re: /\b(?:autodesk\s+autocad|autocad|realdwg)\b/i },
    { id: 'openscad', label: 'OpenSCAD', category: 'CAD', defaultUpAxis: 'z', exts: ['scad'], note: 'Z-up', re: /\bopenscad\b/i },
    { id: 'cadquery', label: 'CadQuery / build123d', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (OCCT XY workplane)', re: /\b(?:build123d|cadquery)\b/i },
    { id: 'plasticity', label: 'Plasticity', category: 'CAD', defaultUpAxis: 'z', exts: ['plasticity'], note: 'Z-up (export axis toggleable)', re: /\bplasticity\b/i },
    { id: 'shapr3d', label: 'Shapr3D', category: 'CAD', defaultUpAxis: 'z', exts: ['shapr'], note: 'Z-up (blue Z vertical)', re: /\bshapr3d\b/i },
    { id: 'alibre', label: 'Alibre Design', category: 'CAD', defaultUpAxis: 'z', exts: ['ad_prt', 'ad_asm'], note: 'Z-up (XY sketch plane)', re: /\balibre(?:\s+design|\s+atom)?\b/i },
    { id: 'spaceclaim', label: 'Ansys SpaceClaim', category: 'CAD', defaultUpAxis: 'z', exts: ['scdoc', 'dsco'], note: 'Z-up (SpaceClaim / Discovery)', re: /\b(?:spaceclaim|ansys\s+discovery|\bansys\b)\b/i },
    { id: 'solvespace', label: 'SolveSpace', category: 'CAD', defaultUpAxis: 'z', exts: ['slvs'], note: 'Z-up', re: /\bsolvespace\b/i },
    { id: 'moi3d', label: 'MoI 3D', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (Top = XY plane)', re: /\b(?:moi\s*3d|moment\s+of\s+inspiration)\b/i },
    { id: 'alias', label: 'Autodesk Alias', category: 'CAD', defaultUpAxis: 'z', exts: ['wire'], note: 'Z-up (automotive surfacing standard)', re: /\b(?:autodesk\s+alias|alias\s+(?:studio|surface|auto|concept))\b/i },
    { id: 'tinkercad', label: 'Tinkercad', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (XY workplane)', re: /\btinkercad\b/i },
    { id: 'bricscad', label: 'BricsCAD', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (DWG WCS)', re: /\b(?:bricscad|bricsys)\b/i },
    { id: 'draftsight', label: 'DraftSight', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (DWG WCS)', re: /\bdraftsight\b/i },
    { id: 'zwcad', label: 'ZWCAD', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (DWG WCS)', re: /\b(?:zwcad|zw3d|zwsoft)\b/i },
    { id: 'nanocad', label: 'nanoCAD', category: 'CAD', defaultUpAxis: 'z', note: 'Z-up (DWG WCS)', re: /\bnanocad\b/i },

    { id: 'bambu-studio', label: 'Bambu Studio', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:bambu\s*studio|bambustudio|bambu\s*lab)\b/i },
    { id: 'orcaslicer', label: 'OrcaSlicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:orca\s*slicer|orcaslicer)\b/i },
    { id: 'prusaslicer', label: 'PrusaSlicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:prusa\s*slicer|prusaslicer|slic3r|superslicer)\b/i },
    { id: 'cura', label: 'UltiMaker Cura', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:ultimaker|cura)\b/i },
    { id: 'chitubox', label: 'CHITUBOX', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (MSLA build plate)', re: /\bchitubox\b/i },
    { id: 'lychee-slicer', label: 'Lychee Slicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (resin/FDM build plate)', re: /\b(?:lychee\s*slicer|lycheeslicer|mango\s*3d)\b/i },
    { id: 'stepcraft', label: 'Stepcraft', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (CNC spindle Z)', re: /\b(?:stepcraft|uccnc|winpc-?nc)\b/i },
    { id: 'mastercam', label: 'Mastercam', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (CNC WCS spindle Z)', re: /\bmastercam\b/i },

    { id: 'sketchup', label: 'SketchUp', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['skp'], note: 'Z-up (blue Z vertical)', re: /\bsketchup\b/i },
    { id: 'revit', label: 'Autodesk Revit', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['rvt', 'rfa'], note: 'Z-up (building elevations)', re: /\b(?:autodesk\s+revit|\brevit\b)\b/i },
    { id: 'archicad', label: 'Archicad', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['pln'], note: 'Z-up (story levels along Z)', re: /\b(?:graphisoft\s+archicad|archicad)\b/i },
    { id: 'vectorworks', label: 'Vectorworks', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['vwx'], note: 'Z-up (3D elevation axis)', re: /\bvectorworks\b/i },
    { id: 'civil3d', label: 'Autodesk Civil 3D', category: 'BIM & Architecture', defaultUpAxis: 'z', note: 'Z-up (survey elevations)', re: /\bcivil\s*3d\b/i },
    { id: 'tekla', label: 'Tekla Structures', category: 'BIM & Architecture', defaultUpAxis: 'z', note: 'Z-up (structural levels)', re: /\b(?:tekla\s+structures|\btekla\b)\b/i },
    { id: 'microstation', label: 'Bentley MicroStation', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['dgn'], note: 'Z-up (3D elevation)', re: /\b(?:microstation|bentley\s+systems)\b/i },
    { id: 'chief-architect', label: 'Chief Architect', category: 'BIM & Architecture', defaultUpAxis: 'z', note: 'Z-up (XY plan, Z elevation)', re: /\bchief\s+architect\b/i },
    { id: 'allplan', label: 'Allplan', category: 'BIM & Architecture', defaultUpAxis: 'z', note: 'Z-up', re: /\b(?:nemetschek\s+allplan|\ballplan\b)\b/i },
    { id: 'navisworks', label: 'Autodesk Navisworks', category: 'BIM & Architecture', defaultUpAxis: 'z', exts: ['nwd', 'nwc'], note: 'Z-up', re: /\bnavisworks\b/i },

    { id: 'blender', label: 'Blender', category: '3D & Sculpting', defaultUpAxis: 'z', formatUpAxis: { OBJ: 'y' }, exts: ['blend'], note: 'Z-up native/STL (OBJ export Y-up)', re: /\b(?:blender|clankercontroller-blenderpreview|khronos gltf blender)\b/i },
    { id: 'maya', label: 'Autodesk Maya', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['ma', 'mb'], note: 'Y-up default (right-handed)', re: /\b(?:autodesk\s+maya|\bmaya\b)\b/i },
    { id: '3dsmax', label: 'Autodesk 3ds Max', category: '3D & Sculpting', defaultUpAxis: 'z', exts: ['max'], note: 'Z-up', re: /\b(?:3ds\s*max|3dsmax)\b/i },
    { id: 'cinema4d', label: 'Cinema 4D', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['c4d'], note: 'Y-up (left-handed)', re: /\b(?:cinema\s*4d|maxon\s+cinema|\bc4d\b)\b/i },
    { id: 'houdini', label: 'SideFX Houdini', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['hip', 'hiplc'], note: 'Y-up (right-handed)', re: /\b(?:sidefx|houdini)\b/i },
    { id: 'zbrush', label: 'ZBrush', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['ztl', 'zpr'], note: 'Y-up floor grid', re: /\b(?:zbrush|pixologic)\b/i },
    { id: 'modo', label: 'Foundry Modo', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['lxo'], note: 'Y-up (right-handed)', re: /\b(?:foundry\s+modo|luxology|\bmodo\b)\b/i },
    { id: 'nomad-sculpt', label: 'Nomad Sculpt', category: '3D & Sculpting', defaultUpAxis: 'y', note: 'Y-up (right-handed)', re: /\bnomad\s*sculpt\b/i },
    { id: 'substance-3d', label: 'Adobe Substance 3D', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['spp', 'sbs'], note: 'Y-up (Painter / Designer / Stager)', re: /\b(?:substance\s*3d|substance\s+painter|substance\s+stager|allegorithmic)\b/i },
    { id: 'marvelous-designer', label: 'Marvelous Designer / CLO3D', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['zprj', 'zpac'], note: 'Y-up (mm)', re: /\b(?:marvelous\s*designer|clo\s*3d|clo3d)\b/i },
    { id: 'daz-studio', label: 'Daz Studio', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['duf'], note: 'Y-up (cm)', re: /\b(?:daz\s*studio|daz3d)\b/i },
    { id: 'character-creator', label: 'Character Creator', category: '3D & Sculpting', defaultUpAxis: 'z', note: 'Z-up (Reallusion native)', re: /\b(?:character\s+creator|reallusion|iclone)\b/i },
    { id: 'blockbench', label: 'Blockbench', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['bbmodel'], note: 'Y-up (X width, Y height, Z length)', re: /\bblockbench\b/i },
    { id: 'magicavoxel', label: 'MagicaVoxel', category: '3D & Sculpting', defaultUpAxis: 'z', exts: ['vox'], note: 'Z-up voxel grid', re: /\bmagicavoxel\b/i },
    { id: 'meshmixer', label: 'Autodesk Meshmixer', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['mix'], note: 'Y-up (XZ ground plane)', re: /\bmeshmixer\b/i },
    { id: 'meshlab', label: 'MeshLab', category: '3D & Sculpting', defaultUpAxis: 'y', note: 'Y-up (VCGLib)', re: /\b(?:meshlab|vcglib)\b/i },
    { id: 'gravity-sketch', label: 'Gravity Sketch', category: '3D & Sculpting', defaultUpAxis: 'y', note: 'Y-up VR workspace', re: /\bgravity\s*sketch\b/i },
    { id: 'lightwave', label: 'LightWave 3D', category: '3D & Sculpting', defaultUpAxis: 'y', exts: ['lwo', 'lws'], note: 'Y-up', re: /\blightwave\b/i },
    { id: 'spline', label: 'Spline', category: '3D & Sculpting', defaultUpAxis: 'y', note: 'Y-up (WebGL / Three.js)', re: /\bspline\s*3d\b|\bspline\.design\b/i },

    { id: 'unreal', label: 'Unreal Engine', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (left-handed, +X forward)', re: /\b(?:unreal\s+engine|epic\s+games\s+unreal|\bue[45]\b)\b/i },
    { id: 'unity', label: 'Unity', category: 'Game & Rendering', defaultUpAxis: 'y', exts: ['unity', 'prefab'], note: 'Y-up (left-handed, +Z forward)', re: /\b(?:unity\s*3d|unity\s+technologies|\bunity\b)\b/i },
    { id: 'godot', label: 'Godot', category: 'Game & Rendering', defaultUpAxis: 'y', exts: ['tscn', 'escn'], note: 'Y-up (right-handed, -Z forward)', re: /\bgodot(?:\s+engine)?\b/i },
    { id: 'keyshot', label: 'KeyShot', category: 'Game & Rendering', defaultUpAxis: 'y', exts: ['bip', 'ksp'], note: 'Y-up', re: /\b(?:luxion\s+keyshot|keyshot)\b/i },
    { id: 'marmoset', label: 'Marmoset Toolbag', category: 'Game & Rendering', defaultUpAxis: 'y', note: 'Y-up', re: /\bmarmoset(?:\s+toolbag)?\b/i },
    { id: 'twinmotion', label: 'Twinmotion', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up', re: /\btwinmotion\b/i },
    { id: 'lumion', label: 'Lumion', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up', re: /\blumion\b/i },
    { id: 'metashape', label: 'Agisoft Metashape', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (GIS/photogrammetry elevation)', re: /\b(?:agisoft|metashape|photoscan)\b/i },
    { id: 'realitycapture', label: 'RealityCapture', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (photogrammetry / laser scan)', re: /\b(?:realitycapture|capturing\s+reality)\b/i },

    { id: 'kicad', label: 'KiCad', category: 'ECAD & Simulation', defaultUpAxis: 'z', exts: ['kicad_pcb'], note: 'Z-up (PCB on XY plane, components +Z)', re: /\bkicad\b/i },
    { id: 'altium', label: 'Altium Designer', category: 'ECAD & Simulation', defaultUpAxis: 'z', note: 'Z-up (PCB on XY plane, components +Z)', re: /\baltium(?:\s+designer)?\b/i },
    { id: 'salome', label: 'SALOME', category: 'ECAD & Simulation', defaultUpAxis: 'z', note: 'Z-up (Open CASCADE kernel)', re: /\bsalome\b/i },
    { id: 'gmsh', label: 'Gmsh', category: 'ECAD & Simulation', defaultUpAxis: 'z', note: 'Z-up', re: /\bgmsh\b/i },
    { id: 'opencascade', label: 'Open CASCADE', category: 'ECAD & Simulation', defaultUpAxis: 'z', note: 'Z-up (OCCT geometry kernel)', re: /\b(?:open\s*cascade|occt)\b/i },
  ];

  const SOURCE_PROGRAM_BY_ID = new Map(SOURCE_PROGRAM_RULES.map((rule) => [rule.id, rule]));

  function listCadProgramDefaults() {
    return SOURCE_PROGRAM_RULES.map((rule) => ({
      id: rule.id,
      label: rule.label,
      category: rule.category,
      defaultUpAxis: rule.defaultUpAxis,
      ...(rule.formatUpAxis ? { formatUpAxis: { ...rule.formatUpAxis } } : {}),
      note: rule.note || `${rule.defaultUpAxis.toUpperCase()}-up`,
    }));
  }

  function resolveProgramDefaultAxis(rule, fmt) {
    if (!rule) return 'z';
    if (fmt === 'GLB' || fmt === 'GLTF') return 'z';
    if (fmt && rule.formatUpAxis && rule.formatUpAxis[fmt]) return rule.formatUpAxis[fmt];
    return rule.defaultUpAxis;
  }

  function detectSourceProgram(hints, { name = '', format = '' } = {}) {
    const list = (Array.isArray(hints) ? hints : [hints])
      .map((s) => String(s || '').replace(/\0+/g, ' ').replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    const fmt = String(format || extOf(name) || '').toUpperCase();
    for (const item of list) {
      const exact = SOURCE_PROGRAM_BY_ID.get(item.toLowerCase());
      if (exact) {
        return {
          id: exact.id,
          label: exact.label,
          category: exact.category,
          defaultUpAxis: resolveProgramDefaultAxis(exact, fmt),
          note: exact.note || '',
          raw: item.slice(0, 140),
        };
      }
    }
    const joined = list.join(' | ');
    if (joined) {
      for (const rule of SOURCE_PROGRAM_RULES) {
        if (rule.re.test(joined)) {
          return {
            id: rule.id,
            label: rule.label,
            category: rule.category,
            defaultUpAxis: resolveProgramDefaultAxis(rule, fmt),
            note: rule.note || '',
            raw: joined.slice(0, 140),
          };
        }
      }
    }
    const cleanName = String(name || '');
    const ext = extOf(cleanName);
    if (ext) {
      for (const rule of SOURCE_PROGRAM_RULES) {
        if (rule.exts && rule.exts.includes(ext)) {
          return {
            id: rule.id,
            label: rule.label,
            category: rule.category,
            defaultUpAxis: resolveProgramDefaultAxis(rule, fmt),
            note: rule.note || '',
            raw: cleanName,
          };
        }
      }
    }
    return null;
  }

  const AXIS_NAMES = ['x', 'y', 'z'];
  const normUpAxisName = (a) => (a === 'x' || a === 'y' || a === 'z' ? a : 'z');

  /**
   * Algorithmic 3D auto-orientation fallback.
   * Evaluates each candidate vertical axis (x, y, z) using six geometric cues:
   *  1. Resting base support at min[w] (flat contact area + 2D footprint coverage)
   *  2. Bottom-vs-top asymmetry (flat base under a stepped/tapered/open top)
   *  3. Multi-part / multi-shell ground-plane coplanarity (print plates, scenes, assemblies)
   *  4. Exclusive origin ground alignment (min[w] ≈ 0 while u/v straddle or offset from 0)
   *  5. Architectural / cylindrical wall alignment (horizontal flats + isotropic vertical walls)
   *  6. Center-of-mass stability + gentle tabletop aspect-ratio tie-breaker
   */
  function detectAutoOrientation(scene, { defaultUpAxis = 'z', programDefaultUpAxis = null } = {}) {
    const fallbackAxis = normUpAxisName(programDefaultUpAxis || defaultUpAxis);
    if (!scene || scene.mode !== '3d' || !scene.positions || !scene.bounds || !scene.stats?.triangles) {
      return { upAxis: fallbackAxis, confidence: 0, reason: 'default', scores: { x: 0, y: 0, z: 0 } };
    }
    const pos = scene.positions;
    const fNorm = scene.normals;
    const triCount = Math.floor(pos.length / 9);
    const bounds = scene.bounds;
    const bMin = bounds.min;
    const bMax = bounds.max;
    const bSize = bounds.size;
    const R = Math.max(1e-4, bounds.radius || Math.hypot(bSize[0], bSize[1], bSize[2]) * 0.5);
    const step = Math.max(1, Math.floor(triCount / 24000));

    const span = [Math.max(1e-6, bSize[0]), Math.max(1e-6, bSize[1]), Math.max(1e-6, bSize[2])];
    const tol = [
      Math.max(span[0] * 0.02, R * 0.004),
      Math.max(span[1] * 0.02, R * 0.004),
      Math.max(span[2] * 0.02, R * 0.004),
    ];

    let totalArea = 0;
    const cSum = [0, 0, 0];
    const flatArea = [0, 0, 0];
    const wallArea = [0, 0, 0];
    const wallNu = [0, 0, 0];
    const wallNv = [0, 0, 0];
    const baseArea = [0, 0, 0];
    const topArea = [0, 0, 0];
    const baseMinU = [Infinity, Infinity, Infinity], baseMaxU = [-Infinity, -Infinity, -Infinity];
    const baseMinV = [Infinity, Infinity, Infinity], baseMaxV = [-Infinity, -Infinity, -Infinity];
    const topMinU = [Infinity, Infinity, Infinity], topMaxU = [-Infinity, -Infinity, -Infinity];
    const topMinV = [Infinity, Infinity, Infinity], topMaxV = [-Infinity, -Infinity, -Infinity];

    const useShellBodies = (scene.parts?.length || 0) < 2 && scene.triGroups && scene.triGroups.length >= triCount;
    const shellMins = useShellBodies ? new Map() : null;

    for (let t = 0; t < triCount; t += step) {
      const o = t * 9;
      const ax = pos[o], ay = pos[o + 1], az = pos[o + 2];
      const bx = pos[o + 3], by = pos[o + 4], bz = pos[o + 5];
      const cx = pos[o + 6], cy = pos[o + 7], cz = pos[o + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const cnx = uy * vz - uz * vy, cny = uz * vx - ux * vz, cnz = ux * vy - uy * vx;
      const dblA = Math.hypot(cnx, cny, cnz);
      if (!(dblA > 1e-12)) continue;
      const area = 0.5 * dblA;
      totalArea += area;
      cSum[0] += area * (ax + bx + cx) / 3;
      cSum[1] += area * (ay + by + cy) / 3;
      cSum[2] += area * (az + bz + cz) / 3;

      let nx, ny, nz;
      if (fNorm && t * 3 + 2 < fNorm.length) {
        nx = fNorm[t * 3]; ny = fNorm[t * 3 + 1]; nz = fNorm[t * 3 + 2];
      } else {
        nx = cnx / dblA; ny = cny / dblA; nz = cnz / dblA;
      }
      const n = [nx, ny, nz];
      const va = [ax, ay, az], vb = [bx, by, bz], vc = [cx, cy, cz];

      if (shellMins && shellMins.size < 128) {
        const g = scene.triGroups[t];
        let sm = shellMins.get(g);
        if (!sm) { sm = [Infinity, Infinity, Infinity]; shellMins.set(g, sm); }
        const mx = Math.min(ax, bx, cx), my = Math.min(ay, by, cy), mz = Math.min(az, bz, cz);
        if (mx < sm[0]) sm[0] = mx;
        if (my < sm[1]) sm[1] = my;
        if (mz < sm[2]) sm[2] = mz;
      }

      for (let w = 0; w < 3; w++) {
        const u = (w + 1) % 3, v = (w + 2) % 3;
        const nw = n[w];
        const absNw = Math.abs(nw);
        if (absNw >= 0.90) flatArea[w] += area;
        if (absNw <= 0.18) {
          wallArea[w] += area;
          wallNu[w] += area * Math.abs(n[u]);
          wallNv[w] += area * Math.abs(n[v]);
        }
        const hiV = Math.max(va[w], vb[w], vc[w]);
        if (hiV <= bMin[w] + tol[w] && absNw >= 0.88) {
          baseArea[w] += nw <= -0.88 ? area : area * 0.5;
          const uLo = Math.min(va[u], vb[u], vc[u]), uHi = Math.max(va[u], vb[u], vc[u]);
          const vLo = Math.min(va[v], vb[v], vc[v]), vHi = Math.max(va[v], vb[v], vc[v]);
          if (uLo < baseMinU[w]) baseMinU[w] = uLo;
          if (uHi > baseMaxU[w]) baseMaxU[w] = uHi;
          if (vLo < baseMinV[w]) baseMinV[w] = vLo;
          if (vHi > baseMaxV[w]) baseMaxV[w] = vHi;
        }
        const loV = Math.min(va[w], vb[w], vc[w]);
        if (loV >= bMax[w] - tol[w] && absNw >= 0.88) {
          topArea[w] += nw >= 0.88 ? area : area * 0.5;
          const uLo = Math.min(va[u], vb[u], vc[u]), uHi = Math.max(va[u], vb[u], vc[u]);
          const vLo = Math.min(va[v], vb[v], vc[v]), vHi = Math.max(va[v], vb[v], vc[v]);
          if (uLo < topMinU[w]) topMinU[w] = uLo;
          if (uHi > topMaxU[w]) topMaxU[w] = uHi;
          if (vLo < topMinV[w]) topMinV[w] = vLo;
          if (vHi > topMaxV[w]) topMaxV[w] = vHi;
        }
      }
    }

    if (!(totalArea > 1e-12)) {
      return { upAxis: fallbackAxis, confidence: 0, reason: 'default', scores: { x: 0, y: 0, z: 0 } };
    }
    const centroid = [cSum[0] / totalArea, cSum[1] / totalArea, cSum[2] / totalArea];

    const bodyMins = [];
    if ((scene.parts?.length || 0) >= 2) {
      for (const p of scene.parts) {
        if (p?.triCount > 0 && p.bounds?.min) bodyMins.push(p.bounds.min);
      }
    } else if (shellMins && shellMins.size >= 2) {
      for (const sm of shellMins.values()) bodyMins.push(sm);
    }

    const sitsOnZero = [false, false, false];
    const straddlesZero = [false, false, false];
    let zeroCount = 0;
    for (let w = 0; w < 3; w++) {
      sitsOnZero[w] = Math.abs(bMin[w]) <= Math.max(span[w] * 0.018, 1e-3) && bMax[w] > span[w] * 0.5;
      straddlesZero[w] = bMin[w] < -span[w] * 0.15 && bMax[w] > span[w] * 0.15;
      if (sitsOnZero[w]) zeroCount += 1;
    }

    const scores = [0, 0, 0];
    const reasons = ['', '', ''];
    for (let w = 0; w < 3; w++) {
      const u = (w + 1) % 3, v = (w + 2) % 3;
      const baseFrac = baseArea[w] / totalArea;
      const topFrac = topArea[w] / totalArea;
      const baseCovU = baseMaxU[w] > baseMinU[w] ? Math.min(1, (baseMaxU[w] - baseMinU[w]) / span[u]) : 0;
      const baseCovV = baseMaxV[w] > baseMinV[w] ? Math.min(1, (baseMaxV[w] - baseMinV[w]) / span[v]) : 0;
      const baseFootprint = Math.sqrt(Math.max(0, baseCovU * baseCovV));
      const baseSupport = Math.min(1, baseFrac * 2.8) * 0.55 + (baseFrac > 0.002 ? baseFootprint * 0.45 : 0);

      const topCovU = topMaxU[w] > topMinU[w] ? Math.min(1, (topMaxU[w] - topMinU[w]) / span[u]) : 0;
      const topCovV = topMaxV[w] > topMinV[w] ? Math.min(1, (topMaxV[w] - topMinV[w]) / span[v]) : 0;
      const topFootprint = Math.sqrt(Math.max(0, topCovU * topCovV));
      const topSupport = Math.min(1, topFrac * 2.8) * 0.55 + (topFrac > 0.002 ? topFootprint * 0.45 : 0);

      const uprightBonus = baseSupport > topSupport + 0.06 ? Math.min(1, (baseSupport - topSupport) * 1.6) : 0;

      let coplanarScore = 0;
      if (bodyMins.length >= 2) {
        let onFloor = 0;
        const floorTol = tol[w] * 1.6;
        for (const bm of bodyMins) {
          if (bm[w] <= bMin[w] + floorTol) onFloor += 1;
        }
        if (onFloor >= 2) coplanarScore = onFloor / bodyMins.length;
      }

      let originScore = 0;
      if (sitsOnZero[w] && zeroCount === 1) {
        originScore = 1.0 + (straddlesZero[u] && straddlesZero[v] ? 0.25 : 0);
      }

      const orthoFrac = Math.min(1, (flatArea[w] + wallArea[w]) / totalArea);
      const wallFrac = wallArea[w] / totalArea;
      const wallIso = (wallNu[w] + wallNv[w]) > 1e-9 ? Math.min(wallNu[w], wallNv[w]) / Math.max(wallNu[w], wallNv[w]) : 0;
      const wallAxisScore = orthoFrac * 0.55 + Math.min(1, wallFrac * 1.4) * wallIso * 0.45;

      const comFrac = (centroid[w] - bMin[w]) / span[w];
      const comScore = comFrac < 0.48 ? Math.min(1, (0.5 - comFrac) * 4.0)
        : comFrac > 0.56 ? -Math.min(0.45, (comFrac - 0.54) * 2.0) : 0;

      const maxH = Math.max(span[u], span[v]);
      const minH = Math.min(span[u], span[v]);
      const aspectScore = span[w] <= minH * 1.1 ? 1.0
        : span[w] <= maxH ? 0.55
        : Math.max(0, 0.45 - (span[w] / maxH - 1) * 0.22);

      const terms: Array<[number, string]> = [
        [baseSupport * 3.2, 'resting base'],
        [coplanarScore * 3.0, 'coplanar base'],
        [wallAxisScore * 1.6, 'vertical walls'],
        [originScore * 1.4, 'ground plane'],
        [uprightBonus * 1.1, 'upright profile'],
        [comScore * 0.9, 'stable mass'],
        [aspectScore * 0.45, 'footprint'],
      ];
      let total = 0;
      let topLabel = 'geometry', topVal = -Infinity;
      for (const [val, label] of terms) {
        total += val;
        if (val > topVal) { topVal = val; topLabel = label; }
      }
      scores[w] = Number(total.toFixed(4));
      reasons[w] = topLabel;
    }

    const order = [0, 1, 2].sort((a, b) => scores[b] - scores[a]);
    const best = order[0], second = order[1];
    const margin = scores[best] - scores[second];
    const confidence = Number(Math.max(0, Math.min(1, margin / Math.max(1.2, Math.abs(scores[best]) * 0.35))).toFixed(3));
    const scoreObj = { x: scores[0], y: scores[1], z: scores[2] };

    if (margin < 0.14) {
      return { upAxis: fallbackAxis, confidence: 0, reason: 'symmetric fallback', scores: scoreObj };
    }
    return {
      upAxis: AXIS_NAMES[best],
      confidence,
      reason: reasons[best],
      scores: scoreObj,
    };
  }

  function resolveSceneOrientation(scene, { programOrientations = null, defaultUpAxis = 'z', autoOrient = true, sourceHint = '', name = '' } = {}) {
    // Machine axes are fixed: Z is up, and a lathe is read from the front like its drawing.
    if (scene?.toolpath) {
      const [yaw, pitch] = { lathe: [0.35, 0.32], laser: [0.3, 0.95] }[scene.toolpath.machine as string] || [0.58, 0.5];
      return { upAxis: 'z', yaw, pitch, source: 'gcode', program: null, confidence: 1, reason: 'Machine axes' };
    }
    const fallbackGlobal = normUpAxisName(defaultUpAxis);
    const program = scene?.sourceProgram || (sourceHint || name ? detectSourceProgram(sourceHint, { name, format: scene?.format || '' }) : null);
    const store = programOrientations && typeof programOrientations === 'object' ? programOrientations : null;
    if (program && store) {
      const saved = store[program.id];
      if (saved && (saved.upAxis === 'x' || saved.upAxis === 'y' || saved.upAxis === 'z')) {
        return {
          upAxis: saved.upAxis,
          yaw: Number.isFinite(saved.yaw) ? saved.yaw : null,
          pitch: Number.isFinite(saved.pitch) ? saved.pitch : null,
          source: 'program-saved',
          program,
          confidence: 1,
          reason: `Saved for ${saved.label || program.label}`,
        };
      }
    }
    if (program?.defaultUpAxis) {
      const stdAxis = normUpAxisName(program.defaultUpAxis);
      return {
        upAxis: stdAxis,
        yaw: null,
        pitch: null,
        source: 'program-default',
        program,
        confidence: 0.9,
        reason: `${program.label} standard (${stdAxis.toUpperCase()}-up)`,
      };
    }
    if (autoOrient !== false && scene && scene.mode === '3d' && scene.stats?.triangles > 0) {
      const auto = detectAutoOrientation(scene, {
        defaultUpAxis: fallbackGlobal,
        programDefaultUpAxis: null,
      });
      if (auto.confidence >= 0.08) {
        return {
          upAxis: auto.upAxis,
          yaw: null,
          pitch: null,
          source: 'auto',
          program,
          confidence: auto.confidence,
          reason: auto.reason,
          scores: auto.scores,
        };
      }
    }
    return {
      upAxis: fallbackGlobal,
      yaw: null,
      pitch: null,
      source: 'global-default',
      program,
      confidence: 0,
      reason: 'Default height axis',
    };
  }

  // ---------- Smart Subject Focus Framing ----------
  // Separates studio floors, cycloramas, sky domes, and distant context neighborhoods
  // from the hero subject so previews open framed on what matters while keeping context visible.
  const FOCUS_BG_NAME_RE = /(?:^|[\s._-])(floor|ground|terrain|site|cyclorama|backdrop|sweep|shadow[_ -]?catcher|sky[_ -]?dome|skydome|skybox|horizon|world|environment|env(?:ironment)?|stage|grid|infinite|landscape|surround(?:ings)?|neighborhood|neighbourhood|context|street|road|pavement|sidewalk|water|ocean|sea|grass|lawn)(?:$|[\s._-\d])/i;
  const FOCUS_GENERIC_PLANE_RE = /^plane(?:\.\d+)?$/i;

  function focusBoundsOfParts(parts, indices) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    let count = 0;
    for (const idx of indices) {
      const b = parts[idx]?.bounds;
      if (!b?.min || !b?.max) continue;
      count++;
      for (let a = 0; a < 3; a++) {
        if (b.min[a] < lo[a]) lo[a] = b.min[a];
        if (b.max[a] > hi[a]) hi[a] = b.max[a];
      }
    }
    if (!count || !Number.isFinite(lo[0])) return null;
    const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    const center = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
    const radius = Math.max(1e-4, Math.hypot(size[0], size[1], size[2]) / 2);
    return { min: lo, max: hi, size, center, radius };
  }

  function focusAxesForUp(upAxis) {
    const w = upAxis === 'x' ? 0 : upAxis === 'y' ? 1 : 2;
    return { u: (w + 1) % 3, v: (w + 2) % 3, w };
  }

  function focusYawPitchFromForward(forward, upAxis) {
    const len = Math.hypot(forward[0], forward[1], forward[2]);
    if (!(len > 1e-8)) return null;
    const f = [forward[0] / len, forward[1] / len, forward[2] / len];
    const { u, v, w } = focusAxesForUp(upAxis);
    // Viewer orbit dir points FROM target TOWARD eye (-forward).
    const d0 = -f[u], d1 = -f[v], d2 = -f[w];
    const yaw = Math.atan2(d0, -d1);
    const pitch = Math.max(-Math.PI / 2 + 0.05, Math.min(Math.PI / 2 - 0.05, Math.asin(Math.max(-1, Math.min(1, d2)))));
    return { yaw, pitch };
  }

  function focusIsBlenderDefaultCamera(cam) {
    if (cam.isDefault) return true;
    if (cam.target || cam.focusDistance) return false;
    const e = cam.eye;
    if (!Array.isArray(e) || e.length !== 3) return false;
    const dist = Math.hypot(e[0] - 7.358891, e[1] - (-6.925791), e[2] - 4.958309);
    return dist < 0.06;
  }

  function weightedMedian(pairs) {
    if (!pairs.length) return 0;
    pairs.sort((a, b) => a[0] - b[0]);
    let total = 0;
    for (const [, wt] of pairs) total += wt;
    const half = total * 0.5;
    let acc = 0;
    for (const [val, wt] of pairs) {
      acc += wt;
      if (acc >= half) return val;
    }
    return pairs[pairs.length - 1][0];
  }

  function resolveSceneFocus(scene, { upAxis = 'z', focusHint = '' } = {}) {
    if (!scene || scene.mode !== '3d' || scene.toolpath || scene.cloud || !Array.isArray(scene.parts) || !scene.parts.length || !scene.bounds) {
      return null;
    }
    const parts = scene.parts;
    const allIndices = [];
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]?.bounds && !parts[i].hidden) allIndices.push(i);
    }
    if (!allIndices.length) return null;

    // Stage 1: Explicit caller focus hint (e.g. part/collection name) or Blender `clanker_focus` tag.
    const hint = String(focusHint || '').trim().toLowerCase();
    if (hint) {
      const tokens = hint.split(',').map((t) => t.trim()).filter(Boolean);
      const matched = allIndices.filter((i) => {
        const nm = String(parts[i].name || '').toLowerCase();
        return tokens.some((tok) => nm.includes(tok));
      });
      if (matched.length && matched.length < allIndices.length) {
        const bounds = focusBoundsOfParts(parts, matched);
        if (bounds) {
          const focusParts = new Set(matched);
          const excludedParts = new Set(allIndices.filter((i) => !focusParts.has(i)));
          return { center: bounds.center, radius: bounds.radius, bounds, focusParts, excludedParts, source: 'focus-hint', reason: `Focused on "${focusHint}"` };
        }
      }
    }
    const tagged = allIndices.filter((i) => parts[i].focus === true);
    if (tagged.length && tagged.length < allIndices.length) {
      const bounds = focusBoundsOfParts(parts, tagged);
      if (bounds) {
        const focusParts = new Set(tagged);
        const excludedParts = new Set(allIndices.filter((i) => !focusParts.has(i)));
        return { center: bounds.center, radius: bounds.radius, bounds, focusParts, excludedParts, source: 'explicit-focus', reason: 'Focused on tagged subject' };
      }
    }

    // Stage 2: Structural background / studio floor / cyclorama / sky-dome exclusion.
    const { u, v, w } = focusAxesForUp(upAxis);
    let active = allIndices.slice();
    const excludedParts = new Set<number>();
    if (active.length >= 2) {
      const maxPasses = Math.min(8, active.length - 1);
      for (let pass = 0; pass < maxPasses && active.length >= 2; pass++) {
        let totalActiveTris = 0;
        for (const i of active) totalActiveTris += Math.max(1, Number(parts[i].triCount) || 0);
        const byRadius = active.slice().sort((a, b) => (parts[b].bounds.radius || 0) - (parts[a].bounds.radius || 0));
        let removed = -1;
        for (const cand of byRadius.slice(0, 4)) {
          const rest = active.filter((i) => i !== cand);
          const restBounds = focusBoundsOfParts(parts, rest);
          if (!restBounds) continue;
          const b = parts[cand].bounds;
          const hu = Math.max(1e-6, b.size[u]);
          const hv = Math.max(1e-6, b.size[v]);
          const hw = Math.max(0, b.size[w]);
          const spanH = Math.max(hu, hv);
          const areaH = Math.max(1e-12, hu * hv);
          const restSpanH = Math.max(1e-6, restBounds.size[u], restBounds.size[v]);
          const restAreaH = Math.max(1e-12, Math.max(1e-6, restBounds.size[u]) * Math.max(1e-6, restBounds.size[v]));
          const spanRatio = spanH / restSpanH;
          const diagRatio = b.radius / Math.max(1e-6, restBounds.radius);
          const flatRatio = hw / spanH;
          const candTris = Math.max(1, Number(parts[cand].triCount) || 0);
          const restTris = Math.max(1, totalActiveTris - candTris);
          const triShare = candTris / Math.max(1, totalActiveTris);
          const densityRatio = (candTris / areaH) / Math.max(1e-12, restTris / restAreaH);
          const name = String(parts[cand].name || '');
          const isNamedBg = FOCUS_BG_NAME_RE.test(name);
          const isGenericPlane = FOCUS_GENERIC_PLANE_RE.test(name.trim());
          const slack = b.radius * 0.04;
          const encloses = b.min[0] <= restBounds.min[0] + slack && b.max[0] >= restBounds.max[0] - slack
            && b.min[1] <= restBounds.min[1] + slack && b.max[1] >= restBounds.max[1] - slack
            && b.min[2] <= restBounds.min[2] + slack && b.max[2] >= restBounds.max[2] - slack;

          const isGiantFlatFloor = flatRatio < 0.08 && spanRatio >= 3.5 && (triShare < 0.15 || densityRatio < 0.04 || isNamedBg || isGenericPlane);
          const isNamedGroundPlane = isNamedBg && flatRatio < 0.05 && spanRatio >= 1.05 && triShare < 0.12 && densityRatio < 0.05;
          const isCycloramaSweep = flatRatio < 0.65 && isNamedBg && spanRatio >= 3.0 && densityRatio < 0.05;
          const isEnclosingShell = encloses && diagRatio >= 3.5 && (triShare < 0.15 || densityRatio < 0.03 || isNamedBg);
          const isNamedBackdrop = isNamedBg && diagRatio >= 2.2 && densityRatio < 0.08;

          if (isGiantFlatFloor || isNamedGroundPlane || isCycloramaSweep || isEnclosingShell || isNamedBackdrop) {
            removed = cand;
            break;
          }
        }
        if (removed < 0) break;
        excludedParts.add(removed);
        active = active.filter((i) => i !== removed);
      }
    }

    // Stage 3: Spatial detail-density hero cluster (hero building inside low-poly neighborhood context).
    let clusterTriggered = false;
    if (active.length >= 4) {
      const fgBounds = focusBoundsOfParts(parts, active);
      if (fgBounds && fgBounds.radius > 1e-4) {
        const med = [0, 1, 2].map((axis) => weightedMedian(active.map((i) => [parts[i].bounds.center[axis], Math.max(1, Number(parts[i].triCount) || 1)])));
        let totalTris = 0;
        for (const i of active) totalTris += Math.max(1, Number(parts[i].triCount) || 1);
        const byDist = active.slice().sort((a, b) => {
          const ca = parts[a].bounds.center, cb = parts[b].bounds.center;
          const da = Math.hypot(ca[0] - med[0], ca[1] - med[1], ca[2] - med[2]);
          const db = Math.hypot(cb[0] - med[0], cb[1] - med[1], cb[2] - med[2]);
          return da - db;
        });
        const core = [];
        let accTris = 0;
        for (const i of byDist) {
          core.push(i);
          accTris += Math.max(1, Number(parts[i].triCount) || 1);
          if (core.length >= 3 && accTris >= totalTris * 0.85) break;
        }
        if (core.length >= 3 && core.length < active.length) {
          let coreBounds = focusBoundsOfParts(parts, core);
          if (coreBounds) {
            // Pull in any touching/adjacent trim parts belonging to the hero cluster.
            const pad = coreBounds.radius * 0.15;
            const coreSet = new Set(core);
            for (const i of byDist) {
              if (coreSet.has(i)) continue;
              const b = parts[i].bounds;
              const touches = b.max[0] >= coreBounds.min[0] - pad && b.min[0] <= coreBounds.max[0] + pad
                && b.max[1] >= coreBounds.min[1] - pad && b.min[1] <= coreBounds.max[1] + pad
                && b.max[2] >= coreBounds.min[2] - pad && b.min[2] <= coreBounds.max[2] + pad;
              if (touches && b.radius <= coreBounds.radius * 1.2) coreSet.add(i);
            }
            const expandedCore = [...coreSet];
            coreBounds = focusBoundsOfParts(parts, expandedCore);
            const outer = active.filter((i) => !coreSet.has(i));
            if (coreBounds && outer.length >= 2 && coreBounds.radius < fgBounds.radius * 0.35) {
              const coreShareParts = expandedCore.length / active.length;
              const outerTris = outer.reduce((s, i) => s + Math.max(1, Number(parts[i].triCount) || 1), 0);
              const coreTris = Math.max(1, totalTris - outerTris);
              const outerVol = Math.max(1e-6, fgBounds.radius * fgBounds.radius * fgBounds.radius);
              const coreVol = Math.max(1e-6, coreBounds.radius * coreBounds.radius * coreBounds.radius);
              const outerDensity = outerTris / outerVol;
              const coreDensity = coreTris / coreVol;
              const outerContextNamed = outer.some((i) => FOCUS_BG_NAME_RE.test(String(parts[i].name || '')));
              if (coreShareParts >= 0.4 || outerDensity < coreDensity * 0.08 || outerContextNamed) {
                for (const i of outer) excludedParts.add(i);
                active = expandedCore;
                clusterTriggered = true;
              }
            }
          }
        }
      }
    }

    const fgBounds = focusBoundsOfParts(parts, active) || scene.bounds;
    const fgSet = new Set(active);

    // Stage 4: Authored non-default scene camera (e.g. Blender hero/detail camera aimed at a specific part of a neighborhood).
    if (Array.isArray(scene.cameras) && scene.cameras.length) {
      const cam = scene.cameras.find((c) => c && c.active !== false && !focusIsBlenderDefaultCamera(c))
        || (!focusIsBlenderDefaultCamera(scene.cameras[0]) ? scene.cameras[0] : null);
      if (cam && Array.isArray(cam.eye) && Array.isArray(cam.forward)) {
        const fLen = Math.hypot(cam.forward[0], cam.forward[1], cam.forward[2]);
        const angles = fLen > 1e-8 ? focusYawPitchFromForward(cam.forward, upAxis) : null;
        if (angles && !cam.ymag) {
          const fwd = [cam.forward[0] / fLen, cam.forward[1] / fLen, cam.forward[2] / fLen];
          const fov = Number.isFinite(cam.yfov) && cam.yfov > 0.05 && cam.yfov < 2.8 ? cam.yfov : (34 * Math.PI) / 180;
          const tanHalf = Math.tan(fov * 0.5);
          const tanCone = Math.tan(fov * 0.62);
          const sceneMaxDist = Math.max(1, scene.bounds.radius * 50);

          // 4a. Camera with explicit Blender target (TRACK_TO / DAMPED_TRACK / DOF focus_object).
          if (Array.isArray(cam.target) && cam.target.length === 3) {
            const toT = [cam.target[0] - cam.eye[0], cam.target[1] - cam.eye[1], cam.target[2] - cam.eye[2]];
            const dist = toT[0] * fwd[0] + toT[1] * fwd[1] + toT[2] * fwd[2];
            if (dist > 1e-4 && dist < sceneMaxDist) {
              const viewHalf = dist * tanHalf;
              const nearParts = active.filter((i) => {
                const c = parts[i].bounds.center;
                const r = parts[i].bounds.radius;
                const d = Math.hypot(c[0] - cam.target[0], c[1] - cam.target[1], c[2] - cam.target[2]);
                return r <= viewHalf * 6 && d <= viewHalf * 1.8 + r;
              });
              const targetBounds = (nearParts.length ? focusBoundsOfParts(parts, nearParts) : null) || fgBounds;
              const radius = Math.max(1e-4, Math.min(targetBounds.radius, viewHalf * 1.4));
              const focusParts = nearParts.length ? new Set(nearParts) : fgSet;
              const camExcluded = new Set(allIndices.filter((i) => !focusParts.has(i)));
              return {
                center: [cam.target[0], cam.target[1], cam.target[2]],
                radius,
                customDist: dist,
                bounds: targetBounds,
                focusParts,
                excludedParts: camExcluded,
                yaw: angles.yaw,
                pitch: angles.pitch,
                source: 'scene-camera',
                reason: `Framed from camera "${cam.name || 'Camera'}"`,
              };
            }
          }

          // 4b. Authored camera without constraint: find foreground parts inside its viewing cone.
          const inCone = [];
          for (const i of active) {
            const b = parts[i].bounds;
            const dx = b.center[0] - cam.eye[0], dy = b.center[1] - cam.eye[1], dz = b.center[2] - cam.eye[2];
            const t = dx * fwd[0] + dy * fwd[1] + dz * fwd[2];
            if (t <= 1e-4 || t > sceneMaxDist) continue;
            const px = dx - fwd[0] * t, py = dy - fwd[1] * t, pz = dz - fwd[2] * t;
            const perp = Math.hypot(px, py, pz);
            if (perp <= t * tanCone + b.radius) {
              const angleRatio = perp / Math.max(1e-4, t * tanHalf + b.radius);
              const dofMatch = cam.focusDistance ? 1 / (1 + Math.abs(t - cam.focusDistance) / Math.max(0.25, cam.focusDistance * 0.5)) : 1;
              const weight = Math.max(1, Number(parts[i].triCount) || 1) * dofMatch / (0.25 + angleRatio * angleRatio);
              inCone.push({ idx: i, t, perp, weight });
            }
          }
          if (inCone.length) {
            const pivotT = cam.focusDistance && cam.focusDistance > 1e-4
              ? cam.focusDistance
              : weightedMedian(inCone.map((item) => [item.t, item.weight]));
            const viewHalf = pivotT * tanHalf;
            const depthBand = Math.max(viewHalf * 2.2, fgBounds.radius * 0.5);
            const focused = inCone
              .filter((item) => Math.abs(item.t - pivotT) <= depthBand && item.perp <= viewHalf * 1.45 + parts[item.idx].bounds.radius)
              .map((item) => item.idx);
            const picked = focused.length ? focused : inCone.map((item) => item.idx);
            const pickedBounds = focusBoundsOfParts(parts, picked) || fgBounds;
            const rayPivot = [cam.eye[0] + fwd[0] * pivotT, cam.eye[1] + fwd[1] * pivotT, cam.eye[2] + fwd[2] * pivotT];
            // If the focused cluster center sits close to the camera axis, pivot right on it for natural orbiting.
            const offset = Math.hypot(pickedBounds.center[0] - rayPivot[0], pickedBounds.center[1] - rayPivot[1], pickedBounds.center[2] - rayPivot[2]);
            const center = offset <= viewHalf * 0.65 ? pickedBounds.center : rayPivot;
            const dist = Math.max(1e-4, (center[0] - cam.eye[0]) * fwd[0] + (center[1] - cam.eye[1]) * fwd[1] + (center[2] - cam.eye[2]) * fwd[2]);
            const radius = Math.max(1e-4, Math.min(pickedBounds.radius, Math.max(dist * tanHalf * 0.9, pickedBounds.radius * 0.5)));
            const focusParts = new Set(picked);
            const camExcluded = new Set(allIndices.filter((i) => !focusParts.has(i)));
            return {
              center,
              radius,
              customDist: dist,
              bounds: pickedBounds,
              focusParts,
              excludedParts: camExcluded,
              yaw: angles.yaw,
              pitch: angles.pitch,
              source: 'scene-camera',
              reason: `Framed from camera "${cam.name || 'Camera'}"`,
            };
          }
        }
      }
    }

    // Stage 5: Use geometric foreground / detail-cluster focus whenever background or distant context was separated.
    if (excludedParts.size > 0 && fgBounds && fgBounds.radius < scene.bounds.radius * 0.75) {
      return {
        center: fgBounds.center,
        radius: fgBounds.radius,
        bounds: fgBounds,
        focusParts: fgSet,
        excludedParts,
        source: clusterTriggered ? 'detail-cluster' : 'foreground-filter',
        reason: clusterTriggered
          ? `Focused on primary subject (${active.length}/${allIndices.length} parts)`
          : `Ignored ${excludedParts.size} background ${excludedParts.size === 1 ? 'part' : 'parts'}`,
      };
    }
    return null;
  }

  function extractStepProgramHints(input) {
    const head = input instanceof Uint8Array
      ? new TextDecoder().decode(input.subarray(0, Math.min(8192, input.byteLength)))
      : String(input || '').slice(0, 8192);
    const headerEnd = head.search(/\bDATA\s*;/i);
    const section = headerEnd >= 0 ? head.slice(0, headerEnd) : head;
    const hints = [];
    for (const tag of ['FILE_NAME', 'FILE_DESCRIPTION']) {
      const m = new RegExp(`\\b${tag}\\s*\\(([\\s\\S]*?)\\)\\s*;`, 'i').exec(section);
      if (!m) continue;
      const strRe = /'((?:''|[^'])*)'/g;
      let sm;
      while ((sm = strRe.exec(m[1]))) {
        const val = sm[1].replace(/''/g, "'").trim();
        if (val) hints.push(val);
      }
    }
    return hints;
  }

  function extractIgesProgramHints(input) {
    const head = input instanceof Uint8Array
      ? new TextDecoder().decode(input.subarray(0, Math.min(8192, input.byteLength)))
      : String(input || '').slice(0, 8192);
    let gRaw = '';
    for (const line of head.split(/\r?\n/)) {
      if (line.length >= 73 && line[72] === 'G') gRaw += line.slice(0, 72);
    }
    if (!gRaw) return [];
    const hints = [];
    const hRe = /\b\d+H([^,;]+)/g;
    let m;
    while ((m = hRe.exec(gRaw))) {
      const val = m[1].trim();
      if (val.length >= 2) hints.push(val);
    }
    return hints;
  }

  function hexToRgb255(hex) {
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
    if (!m) return null;
    const n = parseInt(m[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  // Jacobi eigenvalues (descending) of a 3x3 symmetric matrix for rigid-motion-invariant part matching.
  function sym3Eigenvalues(a00, a11, a22, a01, a02, a12) {
    const m = [a00, a01, a02, a01, a11, a12, a02, a12, a22];
    for (let sweep = 0; sweep < 18; sweep++) {
      const o01 = Math.abs(m[1]), o02 = Math.abs(m[2]), o12 = Math.abs(m[5]);
      const maxOff = Math.max(o01, o02, o12);
      if (maxOff <= 1e-15 * (Math.abs(m[0]) + Math.abs(m[4]) + Math.abs(m[8]) + 1e-30)) break;
      let p = 0, q = 1;
      if (o02 >= o01 && o02 >= o12) { p = 0; q = 2; }
      else if (o12 >= o01 && o12 >= o02) { p = 1; q = 2; }
      const app = m[p * 3 + p], aqq = m[q * 3 + q], apq = m[p * 3 + q];
      if (apq === 0) continue;
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t);
      const s = t * c;
      const r = 3 - p - q;
      const apr = m[p * 3 + r], aqr = m[q * 3 + r];
      m[p * 3 + p] = app - t * apq;
      m[q * 3 + q] = aqq + t * apq;
      m[p * 3 + q] = m[q * 3 + p] = 0;
      m[p * 3 + r] = m[r * 3 + p] = c * apr - s * aqr;
      m[q * 3 + r] = m[r * 3 + q] = s * apr + c * aqr;
    }
    const ev = [m[0], m[4], m[8]];
    ev.sort((a, b) => b - a);
    return ev;
  }

  // Rigid-motion- and subdivision-invariant surface signature (area, volume, max radius, principal radii of gyration).
  function computePartGeoSignatures(partList, positions, triParts) {
    const nParts = partList.length;
    const need = new Uint8Array(nParts);
    let neededCount = 0;
    for (let i = 0; i < nParts; i++) {
      if (!partList[i].color && partList[i].triCount > 0) { need[i] = 1; neededCount++; }
    }
    const sigs = new Array(nParts).fill(null);
    if (neededCount < 2) return sigs;

    const area = new Float64Array(nParts);
    const vol = new Float64Array(nParts);
    const cx = new Float64Array(nParts), cy = new Float64Array(nParts), cz = new Float64Array(nParts);
    const rx = new Float64Array(nParts), ry = new Float64Array(nParts), rz = new Float64Array(nParts);
    const hasRef = new Uint8Array(nParts);
    const triCount = triParts.length;

    for (let t = 0; t < triCount; t++) {
      const p = triParts[t];
      if (!need[p]) continue;
      const o = t * 9;
      const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
      const bx = positions[o + 3], by = positions[o + 4], bz = positions[o + 5];
      const cx0 = positions[o + 6], cy0 = positions[o + 7], cz0 = positions[o + 8];
      if (!hasRef[p]) { hasRef[p] = 1; rx[p] = ax; ry[p] = ay; rz[p] = az; }
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx0 - ax, e2y = cy0 - ay, e2z = cz0 - az;
      const nx = e1y * e2z - e1z * e2y;
      const ny = e1z * e2x - e1x * e2z;
      const nz = e1x * e2y - e1y * e2x;
      const triArea = 0.5 * Math.hypot(nx, ny, nz);
      if (triArea > 0) {
        area[p] += triArea;
        cx[p] += triArea * ((ax + bx + cx0) / 3);
        cy[p] += triArea * ((ay + by + cy0) / 3);
        cz[p] += triArea * ((az + bz + cz0) / 3);
      }
      const dax = ax - rx[p], day = ay - ry[p], daz = az - rz[p];
      const dbx = bx - rx[p], dby = by - ry[p], dbz = bz - rz[p];
      const dcx = cx0 - rx[p], dcy = cy0 - ry[p], dcz = cz0 - rz[p];
      vol[p] += (dax * (dby * dcz - dbz * dcy) + day * (dbz * dcx - dbx * dcz) + daz * (dbx * dcy - dby * dcx)) / 6;
    }

    for (let p = 0; p < nParts; p++) {
      if (area[p] > 0) {
        cx[p] /= area[p]; cy[p] /= area[p]; cz[p] /= area[p];
        vol[p] = Math.abs(vol[p]);
      }
    }

    const cXX = new Float64Array(nParts), cYY = new Float64Array(nParts), cZZ = new Float64Array(nParts);
    const cXY = new Float64Array(nParts), cXZ = new Float64Array(nParts), cYZ = new Float64Array(nParts);
    const rMaxSq = new Float64Array(nParts);

    for (let t = 0; t < triCount; t++) {
      const p = triParts[t];
      if (!need[p] || area[p] <= 0) continue;
      const o = t * 9;
      const mx = cx[p], my = cy[p], mz = cz[p];
      const ux = positions[o] - mx, uy = positions[o + 1] - my, uz = positions[o + 2] - mz;
      const vx = positions[o + 3] - mx, vy = positions[o + 4] - my, vz = positions[o + 5] - mz;
      const wx = positions[o + 6] - mx, wy = positions[o + 7] - my, wz = positions[o + 8] - mz;
      const dMax = Math.max(ux * ux + uy * uy + uz * uz, vx * vx + vy * vy + vz * vz, wx * wx + wy * wy + wz * wz);
      if (dMax > rMaxSq[p]) rMaxSq[p] = dMax;
      const e1x = vx - ux, e1y = vy - uy, e1z = vz - uz;
      const e2x = wx - ux, e2y = wy - uy, e2z = wz - uz;
      const triArea = 0.5 * Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
      if (triArea <= 0) continue;
      const k = triArea / 12;
      const s3x = ux + vx + wx, s3y = uy + vy + wy, s3z = uz + vz + wz;
      cXX[p] += k * (ux * ux + vx * vx + wx * wx + s3x * s3x);
      cYY[p] += k * (uy * uy + vy * vy + wy * wy + s3y * s3y);
      cZZ[p] += k * (uz * uz + vz * vz + wz * wz + s3z * s3z);
      cXY[p] += k * (ux * uy + vx * vy + wx * wy + s3x * s3y);
      cXZ[p] += k * (ux * uz + vx * vz + wx * wz + s3x * s3z);
      cYZ[p] += k * (uy * uz + vy * vz + wy * wz + s3y * s3z);
    }

    for (let p = 0; p < nParts; p++) {
      const a = area[p];
      if (!need[p] || a <= 0) continue;
      const ev = sym3Eigenvalues(cXX[p] / a, cYY[p] / a, cZZ[p] / a, cXY[p] / a, cXZ[p] / a, cYZ[p] / a);
      sigs[p] = {
        area: a,
        vol: vol[p],
        rMax: Math.sqrt(rMaxSq[p]),
        s1: Math.sqrt(Math.max(0, ev[0])),
        s2: Math.sqrt(Math.max(0, ev[1])),
        s3: Math.sqrt(Math.max(0, ev[2])),
      };
    }
    return sigs;
  }

  function samePartGeometry(a, b) {
    if (!a || !b || a.area <= 0 || b.area <= 0) return false;
    const areaMax = Math.max(a.area, b.area);
    if (Math.abs(a.area - b.area) > 0.015 * areaMax) return false;
    const rMax = Math.max(a.rMax, b.rMax);
    if (rMax > 0 && Math.abs(a.rMax - b.rMax) > 0.015 * rMax) return false;
    const volMax = Math.max(a.vol, b.vol);
    if (volMax > 1e-5 * Math.pow(areaMax, 1.5) && Math.abs(a.vol - b.vol) > 0.025 * volMax) return false;
    const sRef = Math.max(a.s1, b.s1, 1e-9);
    return Math.abs(a.s1 - b.s1) <= 0.015 * sRef
      && Math.abs(a.s2 - b.s2) <= 0.015 * sRef
      && Math.abs(a.s3 - b.s3) <= 0.015 * sRef;
  }

  function assignIdenticalPartColors(partList, protoKeys, positions, triParts, mode) {
    if (mode === '3d' && partList.some((p) => !p.color)) {
      const explicitRgbs = [];
      for (const p of partList) {
        if (!p.color) continue;
        const rgb = hexToRgb255(p.color);
        if (rgb) explicitRgbs.push(rgb);
      }
      const isCloseToExplicit = (hex) => {
        if (!explicitRgbs.length) return false;
        const rgb = hexToRgb255(hex);
        if (!rgb) return false;
        for (const e of explicitRgbs) {
          const dr = rgb[0] - e[0], dg = rgb[1] - e[1], db = rgb[2] - e[2];
          if (dr * dr + dg * dg + db * db < 42 * 42) return true;
        }
        return false;
      };
      const usedPalette = new Set();
      let clusterCount = 0;
      const nextColor = () => {
        const idx = clusterCount++;
        if (explicitRgbs.length) {
          for (let k = 0; k < PART_PALETTE.length; k++) {
            const candidate = PART_PALETTE[(idx + k) % PART_PALETTE.length];
            if (!usedPalette.has(candidate) && !isCloseToExplicit(candidate)) {
              usedPalette.add(candidate);
              return candidate;
            }
          }
        }
        const fallback = partColor(idx);
        usedPalette.add(fallback);
        return fallback;
      };

      const sigs = computePartGeoSignatures(partList, positions, triParts);
      const protoColors = new Map();
      const clusters = [];
      for (let i = 0; i < partList.length; i++) {
        const p = partList[i];
        if (p.color) continue;
        const pk = protoKeys[i] || '';
        const sig = sigs[i];
        let matched = pk ? protoColors.get(pk) : '';
        if (!matched && sig) {
          for (const c of clusters) {
            if (samePartGeometry(sig, c.sig)) { matched = c.color; break; }
          }
        }
        if (!matched) {
          matched = nextColor();
          if (sig) clusters.push({ sig, color: matched });
        }
        if (pk && !protoColors.has(pk)) protoColors.set(pk, matched);
        p.color = matched;
      }
    }
    for (let i = 0; i < partList.length; i++) {
      if (!partList[i].color) partList[i].color = partColor(i);
    }
  }

  function finalizeScene({ mode, format, unit = 'mm', parts, triList, indexedMeshes, positions: prePos, normals: preNorm, triParts: preParts, triFaces: preFaces, triFacesList, triGroupsList, edges, texts, fills, points, previewImage, note, version, cadFeatures, assemblyTree, sourceProgram, surface }: Record<string, any>) {
    const triCount = prePos
      ? Math.floor(prePos.length / 9)
      : indexedMeshes
        ? indexedMeshes.reduce((n, mesh: ClankerOcctMesh) => n + Math.floor(mesh.index.array.length / 3), 0)
        : Math.floor((triList?.length || 0) / 10);
    const positions = prePos || new Float32Array(triCount * 9);
    const normals = preNorm || new Float32Array(triCount * 3);
    const triParts = preParts || new Int32Array(triCount);
    const triFaces = preFaces || new Int32Array(triCount).fill(-1);
    const sceneBounds = emptyBounds();
    const partBounds = parts.map(() => emptyBounds());
    for (const p of parts) { p.triCount = 0; p.edgeCount = 0; p.textCount = 0; p.fillCount = 0; p.pointCount = 0; }
    const maxPart = Math.max(0, parts.length - 1);

    if (prePos) {
      const needNorm = !preNorm;
      for (let i = 0; i < triCount; i++) {
        const p9 = i * 9;
        const ax = positions[p9], ay = positions[p9 + 1], az = positions[p9 + 2];
        const bx = positions[p9 + 3], by = positions[p9 + 4], bz = positions[p9 + 5];
        const cx = positions[p9 + 6], cy = positions[p9 + 7], cz = positions[p9 + 8];
        let pIdx = triParts[i] | 0;
        if (pIdx < 0) pIdx = 0;
        else if (pIdx > maxPart) pIdx = maxPart;
        triParts[i] = pIdx;
        if (needNorm) {
          const ux = bx - ax, uy = by - ay, uz = bz - az;
          const vx = cx - ax, vy = cy - ay, vz = cz - az;
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
          const n3 = i * 3;
          if (len > 1e-12) { const inv = 1 / len; normals[n3] = nx * inv; normals[n3 + 1] = ny * inv; normals[n3 + 2] = nz * inv; }
          else { normals[n3] = 0; normals[n3 + 1] = 0; normals[n3 + 2] = 1; }
        }
        if (triFacesList && !preFaces && i < triFacesList.length) triFaces[i] = triFacesList[i];
        parts[pIdx].triCount += 1;
        const pb = partBounds[pIdx], mn = pb.min, mx = pb.max;
        if (ax < mn[0]) mn[0] = ax; if (ay < mn[1]) mn[1] = ay; if (az < mn[2]) mn[2] = az;
        if (ax > mx[0]) mx[0] = ax; if (ay > mx[1]) mx[1] = ay; if (az > mx[2]) mx[2] = az;
        if (bx < mn[0]) mn[0] = bx; if (by < mn[1]) mn[1] = by; if (bz < mn[2]) mn[2] = bz;
        if (bx > mx[0]) mx[0] = bx; if (by > mx[1]) mx[1] = by; if (bz > mx[2]) mx[2] = bz;
        if (cx < mn[0]) mn[0] = cx; if (cy < mn[1]) mn[1] = cy; if (cz < mn[2]) mn[2] = cz;
        if (cx > mx[0]) mx[0] = cx; if (cy > mx[1]) mx[1] = cy; if (cz > mx[2]) mx[2] = cz;
      }
      for (let pIdx = 0; pIdx < partBounds.length; pIdx++) {
        const pb = partBounds[pIdx];
        if (Number.isFinite(pb.min[0])) {
          expandBounds(sceneBounds, pb.min[0], pb.min[1], pb.min[2]);
          expandBounds(sceneBounds, pb.max[0], pb.max[1], pb.max[2]);
        }
      }
    } else if (indexedMeshes) {
      let i = 0, faceBase = 0;
      for (let pIdx = 0; pIdx < indexedMeshes.length; pIdx++) {
        const mesh = indexedMeshes[pIdx], ps = mesh.attributes.position.array, ix = mesh.index.array, tc = Math.floor(ix.length / 3);
        if (Array.isArray(mesh.brep_faces) && mesh.brep_faces.length) {
          for (let fi = 0; fi < mesh.brep_faces.length; fi++) {
            const bf = mesh.brep_faces[fi], first = Math.max(0, bf.first | 0), last = Math.min(tc - 1, bf.last | 0);
            if (last >= first)
              triFaces.fill(faceBase + fi, i + first, i + last + 1);
          }
          faceBase += mesh.brep_faces.length;
        }
        const pb = partBounds[pIdx], mn = pb.min, mx = pb.max;
        for (let j = 0; j < tc; j++, i++) {
          const k = j * 3, a = ix[k] * 3, b = ix[k + 1] * 3, c = ix[k + 2] * 3;
          const ax = ps[a], ay = ps[a + 1], az = ps[a + 2], bx = ps[b], by = ps[b + 1], bz = ps[b + 2], cx = ps[c], cy = ps[c + 1], cz = ps[c + 2];
          const p9 = i * 9;
          positions[p9] = ax; positions[p9 + 1] = ay; positions[p9 + 2] = az;
          positions[p9 + 3] = bx; positions[p9 + 4] = by; positions[p9 + 5] = bz;
          positions[p9 + 6] = cx; positions[p9 + 7] = cy; positions[p9 + 8] = cz;
          const ux = bx - ax, uy = by - ay, uz = bz - az;
          const vx = cx - ax, vy = cy - ay, vz = cz - az;
          const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
          const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
          const n3 = i * 3;
          if (len > 1e-12) { const inv = 1 / len; normals[n3] = nx * inv; normals[n3 + 1] = ny * inv; normals[n3 + 2] = nz * inv; }
          else { normals[n3] = 0; normals[n3 + 1] = 0; normals[n3 + 2] = 1; }
          triParts[i] = pIdx;
          if (ax < mn[0]) mn[0] = ax; if (ay < mn[1]) mn[1] = ay; if (az < mn[2]) mn[2] = az;
          if (ax > mx[0]) mx[0] = ax; if (ay > mx[1]) mx[1] = ay; if (az > mx[2]) mx[2] = az;
          if (bx < mn[0]) mn[0] = bx; if (by < mn[1]) mn[1] = by; if (bz < mn[2]) mn[2] = bz;
          if (bx > mx[0]) mx[0] = bx; if (by > mx[1]) mx[1] = by; if (bz > mx[2]) mx[2] = bz;
          if (cx < mn[0]) mn[0] = cx; if (cy < mn[1]) mn[1] = cy; if (cz < mn[2]) mn[2] = cz;
          if (cx > mx[0]) mx[0] = cx; if (cy > mx[1]) mx[1] = cy; if (cz > mx[2]) mx[2] = cz;
        }
        parts[pIdx].triCount += tc;
        if (Number.isFinite(mn[0])) {
          expandBounds(sceneBounds, mn[0], mn[1], mn[2]);
          expandBounds(sceneBounds, mx[0], mx[1], mx[2]);
        }
      }
    } else {
      for (let i = 0; i < triCount; i++) {
        const o = i * 10;
        const ax = triList[o], ay = triList[o + 1], az = triList[o + 2];
        const bx = triList[o + 3], by = triList[o + 4], bz = triList[o + 5];
        const cx = triList[o + 6], cy = triList[o + 7], cz = triList[o + 8];
        let pIdx = triList[o + 9] | 0;
        if (pIdx < 0) pIdx = 0;
        else if (pIdx > maxPart) pIdx = maxPart;
        const p9 = i * 9;
        positions[p9] = ax; positions[p9 + 1] = ay; positions[p9 + 2] = az;
        positions[p9 + 3] = bx; positions[p9 + 4] = by; positions[p9 + 5] = bz;
        positions[p9 + 6] = cx; positions[p9 + 7] = cy; positions[p9 + 8] = cz;
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        const n3 = i * 3;
        if (len > 1e-12) { const inv = 1 / len; normals[n3] = nx * inv; normals[n3 + 1] = ny * inv; normals[n3 + 2] = nz * inv; }
        else { normals[n3] = 0; normals[n3 + 1] = 0; normals[n3 + 2] = 1; }
        triParts[i] = pIdx;
        if (triFacesList && i < triFacesList.length) triFaces[i] = triFacesList[i];
        parts[pIdx].triCount += 1;
        const pb = partBounds[pIdx], mn = pb.min, mx = pb.max;
        if (ax < mn[0]) mn[0] = ax; if (ay < mn[1]) mn[1] = ay; if (az < mn[2]) mn[2] = az;
        if (ax > mx[0]) mx[0] = ax; if (ay > mx[1]) mx[1] = ay; if (az > mx[2]) mx[2] = az;
        if (bx < mn[0]) mn[0] = bx; if (by < mn[1]) mn[1] = by; if (bz < mn[2]) mn[2] = bz;
        if (bx > mx[0]) mx[0] = bx; if (by > mx[1]) mx[1] = by; if (bz > mx[2]) mx[2] = bz;
        if (cx < mn[0]) mn[0] = cx; if (cy < mn[1]) mn[1] = cy; if (cz < mn[2]) mn[2] = cz;
        if (cx > mx[0]) mx[0] = cx; if (cy > mx[1]) mx[1] = cy; if (cz > mx[2]) mx[2] = cz;
      }
      for (let pIdx = 0; pIdx < partBounds.length; pIdx++) {
        const pb = partBounds[pIdx];
        if (Number.isFinite(pb.min[0])) {
          expandBounds(sceneBounds, pb.min[0], pb.min[1], pb.min[2]);
          expandBounds(sceneBounds, pb.max[0], pb.max[1], pb.max[2]);
        }
      }
    }
    const cleanEdges = [];
    let hasClear = false;
    for (const edge of edges || []) {
      if (!edge?.points || edge.points.length < 2) continue;
      const pIdx = Math.max(0, Math.min(parts.length - 1, edge.part | 0));
      if (!edge.clear) {
        parts[pIdx].edgeCount += 1;
        for (const pt of edge.points) {
          const z = pt[2] || 0;
          expandBounds(sceneBounds, pt[0], pt[1], z);
          expandBounds(partBounds[pIdx], pt[0], pt[1], z);
        }
      } else hasClear = true;
      const rec: Record<string, any> = { part: pIdx, color: edge.color || parts[pIdx].color, points: edge.points };
      if (edge.width > 0) rec.width = edge.width;
      if (edge.lineType) rec.lineType = edge.lineType;
      if (edge.closed) rec.closed = true;
      if (edge.clear) rec.clear = true;
      if (edge.seq != null) rec.seq = edge.seq;
      cleanEdges.push(rec);
    }

    const cleanFills = [];
    for (const fill of fills || []) {
      if (!fill?.rings || !fill.rings.length) continue;
      const rings = fill.rings.filter((r) => Array.isArray(r) && r.length >= 3);
      if (!rings.length) continue;
      const pIdx = Math.max(0, Math.min(parts.length - 1, fill.part | 0));
      if (!fill.clear) {
        parts[pIdx].fillCount += 1;
        for (const ring of rings) {
          for (const pt of ring) {
            const z = pt[2] || 0;
            expandBounds(sceneBounds, pt[0], pt[1], z);
            expandBounds(partBounds[pIdx], pt[0], pt[1], z);
          }
        }
      } else hasClear = true;
      const rec: Record<string, any> = { part: pIdx, color: fill.color || parts[pIdx].color, rings, opacity: fill.opacity ?? 0.28 };
      if (fill.clear) rec.clear = true;
      if (fill.union) rec.union = true;
      if (fill.seq != null) rec.seq = fill.seq;
      cleanFills.push(rec);
    }

    const cleanPoints = [];
    for (const pt of points || []) {
      if (!Number.isFinite(pt?.x) || !Number.isFinite(pt?.y)) continue;
      const pIdx = Math.max(0, Math.min(parts.length - 1, pt.part | 0));
      parts[pIdx].pointCount += 1;
      const z = pt.z || 0;
      expandBounds(sceneBounds, pt.x, pt.y, z);
      expandBounds(partBounds[pIdx], pt.x, pt.y, z);
      cleanPoints.push({ part: pIdx, color: pt.color || parts[pIdx].color, x: pt.x, y: pt.y, z });
    }

    const cleanTexts = [];
    for (const t of texts || []) {
      if (!t?.text) continue;
      const pIdx = Math.max(0, Math.min(parts.length - 1, t.part | 0));
      parts[pIdx].textCount += 1;
      const z = t.z || 0;
      expandBounds(sceneBounds, t.x, t.y, z);
      expandBounds(partBounds[pIdx], t.x, t.y, z);
      cleanTexts.push({ ...t, part: pIdx, color: t.color || parts[pIdx].color });
    }

    const nonEmptyParts = [];
    const protoKeys = [];
    const remap = new Int32Array(parts.length).fill(-1);
    parts.forEach((p, idx) => {
      const entityCount = p.triCount + p.edgeCount + p.textCount + p.fillCount + p.pointCount;
      if (entityCount > 0 || parts.length === 1) {
        remap[idx] = nonEmptyParts.length;
        protoKeys.push(p.protoKey || '');
        nonEmptyParts.push({
          id: p.id || `part-${nonEmptyParts.length + 1}`,
          name: p.name || `Part ${nonEmptyParts.length + 1}`,
          color: p.color || '',
          triCount: p.triCount,
          edgeCount: p.edgeCount,
          textCount: p.textCount,
          fillCount: p.fillCount,
          count: entityCount,
          ...(p.hidden ? { hidden: true } : {}),
          ...(p.focus ? { focus: true } : {}),
          ...(p.role ? { role: p.role } : {}),
          ...(p.plate ? { plate: p.plate } : {}),
          ...(p.filament ? { filament: p.filament } : {}),
          bounds: finalizeBounds(partBounds[idx]),
        });
      }
    });
    const cloud = surface?.cloud?.count ? surface.cloud : null;
    if (cloud) {
      const box = cloudBounds(cloud);
      expandBounds(sceneBounds, box.min[0], box.min[1], box.min[2]);
      expandBounds(sceneBounds, box.max[0], box.max[1], box.max[2]);
      if (!triCount && nonEmptyParts[0]) nonEmptyParts[0].bounds = finalizeBounds(sceneBounds);
    }
    if (!nonEmptyParts.length) {
      protoKeys.push('');
      nonEmptyParts.push({ id: 'part-1', name: 'Model', color: partColor(0), triCount: 0, edgeCount: 0, textCount: 0, fillCount: 0, count: 0, bounds: finalizeBounds(sceneBounds) });
    }
    for (let i = 0; i < triCount; i++) triParts[i] = Math.max(0, remap[triParts[i]]);
    assignIdenticalPartColors(nonEmptyParts, protoKeys, positions, triParts, mode);
    for (const e of cleanEdges) { e.part = Math.max(0, remap[e.part]); if (!e.color) e.color = nonEmptyParts[e.part].color; }
    for (const f of cleanFills) { f.part = Math.max(0, remap[f.part]); if (!f.color) f.color = nonEmptyParts[f.part].color; }
    for (const pt of cleanPoints) { pt.part = Math.max(0, remap[pt.part]); if (!pt.color) pt.color = nonEmptyParts[pt.part].color; }
    for (const t of cleanTexts) { t.part = Math.max(0, remap[t.part]); if (!t.color) t.color = nonEmptyParts[t.part].color; }
    if (cadFeatures?.circles) {
      for (const c of cadFeatures.circles) {
        if (c && c.part != null) c.part = Math.max(0, remap[c.part]);
      }
    }
    const cleanTreeNodes = (nodes) => {
      const out = [];
      for (const node of Array.isArray(nodes) ? nodes : []) {
        if (!node) continue;
        if (node.kind === 'part') {
          const mapped = remap[node.part];
          if (mapped != null && mapped >= 0) out.push({ kind: 'part', part: mapped });
        } else if (node.kind === 'assembly') {
          const children = cleanTreeNodes(node.children);
          if (!children.length) continue;
          if (!node.name) out.push(...children);
          else out.push({ kind: 'assembly', name: String(node.name), children });
        }
      }
      return out;
    };
    const inferPathTree = (partList) => {
      if (mode !== '3d' || partList.length < 2) return null;
      const splitParts = partList.map((p, idx) => {
        const segs = String(p.name || '').split(/\s*(?:\/|::|\\)\s*/).filter(Boolean);
        return { idx, segs };
      });
      if (!splitParts.some((s) => s.segs.length > 1)) return null;
      const root = [];
      const insert = (list, segs, idx) => {
        if (segs.length <= 1) { list.push({ kind: 'part', part: idx }); return; }
        const head = segs[0];
        let grp = list.find((n) => n.kind === 'assembly' && n.name === head);
        if (!grp) { grp = { kind: 'assembly', name: head, children: [] }; list.push(grp); }
        insert(grp.children, segs.slice(1), idx);
      };
      for (const s of splitParts) insert(root, s.segs, s.idx);
      return root.some((n) => n.kind === 'assembly') ? root : null;
    };
    const remappedTree = Array.isArray(assemblyTree) && assemblyTree.length ? cleanTreeNodes(assemblyTree) : null;
    const finalTree = remappedTree?.some((n) => n.kind === 'assembly') ? remappedTree : inferPathTree(nonEmptyParts);
    let triGroups = null;
    if (triGroupsList && triGroupsList.length >= triCount && triCount > 0) {
      triGroups = triGroupsList instanceof Int32Array
        ? (triGroupsList.length === triCount ? triGroupsList : triGroupsList.slice(0, triCount))
        : Int32Array.from(triGroupsList.slice(0, triCount));
    }

    return {
      mode,
      format,
      unit: unit || 'mm',
      ...(sourceProgram ? { sourceProgram } : {}),
      parts: nonEmptyParts,
      ...(finalTree ? { assemblyTree: finalTree } : {}),
      positions,
      normals,
      triParts,
      triFaces,
      triGroups,
      edges: cleanEdges,
      fills: cleanFills,
      points: cleanPoints,
      texts: cleanTexts,
      ...(hasClear ? { hasClear: true } : {}),
      previewImage: previewImage || null,
      bounds: finalizeBounds(sceneBounds),
      cadFeatures: cadFeatures || { faces: [], circles: [] },
      stats: {
        triangles: triCount,
        edges: cleanEdges.length,
        entities: cleanEdges.filter((e) => !e.clear).length + cleanTexts.length + cleanFills.filter((f) => !f.clear).length + cleanPoints.length,
        parts: nonEmptyParts.length,
        version: version || '',
        note: note || '',
        ...(cloud ? { points: cloud.count } : {}),
      },
      ...surfaceFields(surface, triCount),
    };
  }

  /** Optional authored data (normals, UVs, colours, materials, cloud, print metadata); per-triangle arrays must match. */
  function surfaceFields(surface, triCount) {
    const out: Record<string, any> = {};
    if (!surface) return out;
    const perTri = { vertexNormals: 9, uvs: 6, vertexColors: 12, triMaterials: 1 };
    for (const [key, size] of Object.entries(perTri)) {
      if (triCount && surface[key]?.length === triCount * size) out[key] = surface[key];
    }
    if (out.uvs || out.triMaterials) {
      out.materials = surface.materials || [];
      out.images = surface.images || [];
    }
    if (surface.wireEdges?.length) out.wireEdges = surface.wireEdges;
    if (surface.cameras?.length) out.cameras = surface.cameras;
    if (surface.rig?.clips?.length) out.rig = surface.rig;
    if (surface.cloud?.count) out.cloud = surface.cloud;
    if (surface.fea) out.fea = surface.fea;
    if (surface.print) out.print = surface.print;
    // One mesh split into Top/Front/... for picking: these "parts" are faces of one body, not bodies.
    if (surface.faceRegions) out.faceRegions = true;
    return out;
  }

  // Splat captures carry far-away floaters: frame the central 98 % so they do not shrink the subject.
  function cloudBounds(cloud) {
    const { positions, count, kind } = cloud;
    const lo = [0, 0, 0], hi = [0, 0, 0];
    const step = Math.max(1, Math.floor(count / 60000));
    for (let c = 0; c < 3; c++) {
      if (kind !== 'splat') {
        let min = Infinity, max = -Infinity;
        for (let i = 0; i < count; i++) { const v = positions[i * 3 + c]; if (v < min) min = v; if (v > max) max = v; }
        lo[c] = min; hi[c] = max;
        continue;
      }
      const sample = new Float32Array(Math.ceil(count / step));
      for (let i = 0, n = 0; i < count; i += step) sample[n++] = positions[i * 3 + c];
      sample.sort();
      lo[c] = sample[Math.floor((sample.length - 1) * 0.01)];
      hi[c] = sample[Math.ceil((sample.length - 1) * 0.99)];
    }
    return { min: lo, max: hi };
  }

  const STL_REGION_DEFS = [
    { id: 'top', name: 'Top (+Z)', color: '#7aa2f7' },
    { id: 'bottom', name: 'Bottom (-Z)', color: '#73daca' },
    { id: 'front', name: 'Front (+Y)', color: '#9ece6a' },
    { id: 'back', name: 'Back (-Y)', color: '#e0af68' },
    { id: 'right', name: 'Right (+X)', color: '#bb9af7' },
    { id: 'left', name: 'Left (-X)', color: '#7dcfff' },
  ];

  function stlShellGroupsPositions(positions: Float32Array, triCount: number) {
    if (triCount < 2) return null;
    const parent = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) parent[i] = i;
    const u32 = new Uint32Array(positions.buffer, positions.byteOffset, triCount * 9);
    let cap = 16;
    while (cap < triCount * 2) cap <<= 1;
    let mask = cap - 1;
    let keys = new Uint32Array(cap * 3);
    let owner = new Int32Array(cap).fill(-1);
    let used = 0;
    const rehash = () => {
      const oldCap = cap, oldKeys = keys, oldOwner = owner;
      cap <<= 1; mask = cap - 1;
      keys = new Uint32Array(cap * 3);
      owner = new Int32Array(cap).fill(-1);
      for (let s = 0; s < oldCap; s++) {
        const own = oldOwner[s];
        if (own < 0) continue;
        const s3 = s * 3;
        const bx = oldKeys[s3], by = oldKeys[s3 + 1], bz = oldKeys[s3 + 2];
        let h = (Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) & mask;
        while (owner[h] >= 0) h = (h + 1) & mask;
        owner[h] = own;
        const h3 = h * 3;
        keys[h3] = bx; keys[h3 + 1] = by; keys[h3 + 2] = bz;
      }
    };
    for (let i = 0; i < triCount; i++) {
      const base = i * 9;
      for (let v = 0; v < 3; v++) {
        const o = base + v * 3;
        let bx = u32[o], by = u32[o + 1], bz = u32[o + 2];
        if (bx === 0x80000000) bx = 0;
        if (by === 0x80000000) by = 0;
        if (bz === 0x80000000) bz = 0;
        if (used * 10 >= cap * 7) rehash();
        let h = (Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) & mask;
        for (;;) {
          const other = owner[h];
          if (other < 0) {
            owner[h] = i;
            const h3 = h * 3;
            keys[h3] = bx; keys[h3 + 1] = by; keys[h3 + 2] = bz;
            used++;
            break;
          }
          const h3 = h * 3;
          if (keys[h3] === bx && keys[h3 + 1] === by && keys[h3 + 2] === bz) {
            let a = other, b = i;
            while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; }
            while (parent[b] !== b) { parent[b] = parent[parent[b]]; b = parent[b]; }
            if (a !== b) parent[a] = b;
            break;
          }
          h = (h + 1) & mask;
        }
      }
    }
    const ids = new Int32Array(triCount).fill(-1);
    const groups = new Int32Array(triCount);
    let next = 0;
    for (let i = 0; i < triCount; i++) {
      let r = i;
      while (parent[r] !== r) { parent[r] = parent[parent[r]]; r = parent[r]; }
      if (ids[r] < 0) ids[r] = next++;
      groups[i] = ids[r];
    }
    return groups;
  }

  function segmentSingleStlPositions(positions: Float32Array, normals: Float32Array, triParts: Int32Array, triCount: number) {
    const useRegions = triCount >= 6;
    for (let i = 0; i < triCount; i++) {
      const o = i * 9;
      const ax = positions[o], ay = positions[o + 1], az = positions[o + 2];
      const ux = positions[o + 3] - ax, uy = positions[o + 4] - ay, uz = positions[o + 5] - az;
      const vx = positions[o + 6] - ax, vy = positions[o + 7] - ay, vz = positions[o + 8] - az;
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      if (len > 1e-12) { const inv = 1 / len; nx *= inv; ny *= inv; nz *= inv; }
      else { nx = 0; ny = 0; nz = 1; }
      const n3 = i * 3;
      normals[n3] = nx; normals[n3 + 1] = ny; normals[n3 + 2] = nz;
      if (useRegions) {
        const abx = nx < 0 ? -nx : nx, aby = ny < 0 ? -ny : ny, abz = nz < 0 ? -nz : nz;
        if (abz >= abx && abz >= aby) triParts[i] = nz >= 0 ? 0 : 1;
        else if (aby >= abx) triParts[i] = ny >= 0 ? 2 : 3;
        else triParts[i] = nx >= 0 ? 4 : 5;
      } else {
        triParts[i] = 0;
      }
    }
    return useRegions ? STL_REGION_DEFS.map((d) => ({ ...d })) : [{ id: 'stl-solid', name: 'Solid', color: partColor(0) }];
  }

  function stlShellGroups(triList) {
    const triCount = Math.floor(triList.length / 10);
    if (triCount < 2) return null;
    const pos = new Float32Array(triCount * 9);
    for (let i = 0; i < triCount; i++) {
      const o = i * 10, p = i * 9;
      pos[p] = triList[o] || 0; pos[p + 1] = triList[o + 1] || 0; pos[p + 2] = triList[o + 2] || 0;
      pos[p + 3] = triList[o + 3] || 0; pos[p + 4] = triList[o + 4] || 0; pos[p + 5] = triList[o + 5] || 0;
      pos[p + 6] = triList[o + 6] || 0; pos[p + 7] = triList[o + 7] || 0; pos[p + 8] = triList[o + 8] || 0;
    }
    return stlShellGroupsPositions(pos, triCount);
  }

  function segmentSingleStlMesh(triList) {
    const triCount = Math.floor(triList.length / 10);
    if (triCount < 6) return [{ id: 'stl-solid', name: 'Solid', color: partColor(0) }];
    for (let i = 0; i < triCount; i++) {
      const o = i * 10;
      const ax = triList[o], ay = triList[o + 1], az = triList[o + 2];
      const ux = triList[o + 3] - ax, uy = triList[o + 4] - ay, uz = triList[o + 5] - az;
      const vx = triList[o + 6] - ax, vy = triList[o + 7] - ay, vz = triList[o + 8] - az;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      let fnx = 0, fny = 0, fnz = 1;
      if (len > 1e-12) { const inv = 1 / len; fnx = nx * inv; fny = ny * inv; fnz = nz * inv; }
      const abx = fnx < 0 ? -fnx : fnx, aby = fny < 0 ? -fny : fny, abz = fnz < 0 ? -fnz : fnz;
      if (abz >= abx && abz >= aby) triList[o + 9] = fnz >= 0 ? 0 : 1;
      else if (aby >= abx) triList[o + 9] = fny >= 0 ? 2 : 3;
      else triList[o + 9] = fnx >= 0 ? 4 : 5;
    }
    return STL_REGION_DEFS.map((d) => ({ ...d }));
  }

  function buildHuff(lengths) {
    const maxBits = lengths.reduce((m, l) => (l > m ? l : m), 0);
    if (maxBits === 0) return { table: new Int32Array(1), maxBits: 1 };
    const counts = new Int32Array(maxBits + 1);
    for (let i = 0; i < lengths.length; i++) if (lengths[i]) counts[lengths[i]] += 1;
    const nextCode = new Int32Array(maxBits + 1);
    let code = 0;
    for (let b = 1; b <= maxBits; b++) {
      code = (code + counts[b - 1]) << 1;
      nextCode[b] = code;
    }
    const table = new Int32Array(1 << maxBits).fill(-1);
    for (let sym = 0; sym < lengths.length; sym++) {
      const len = lengths[sym];
      if (!len) continue;
      let c = nextCode[len]++;
      let rev = 0;
      for (let b = 0; b < len; b++) { rev = (rev << 1) | (c & 1); c >>>= 1; }
      const step = 1 << len;
      const entry = (sym << 5) | len;
      for (let idx = rev; idx < table.length; idx += step) table[idx] = entry;
    }
    return { table, maxBits };
  }

  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const FIXED_LIT = (() => {
    const l = new Uint8Array(288);
    for (let i = 0; i <= 143; i++) l[i] = 8;
    for (let i = 144; i <= 255; i++) l[i] = 9;
    for (let i = 256; i <= 279; i++) l[i] = 7;
    for (let i = 280; i <= 287; i++) l[i] = 8;
    return buildHuff(l);
  })();
  const FIXED_DIST = buildHuff(new Uint8Array(32).fill(5));

  function inflateRaw(src, expectedSize = 0) {
    const srcLen = src.length;
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const bits = (n) => {
      if (!n) return 0;
      while (bitCnt < n && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
      const v = bitBuf & ((1 << n) - 1);
      bitBuf >>>= n;
      bitCnt -= n;
      return v;
    };
    const decode = (h) => {
      const mb = h.maxBits;
      while (bitCnt < mb && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
      const e = h.table[bitBuf & ((1 << mb) - 1)];
      if (e < 0) throw new Error('Invalid deflate stream');
      const len = e & 31;
      bitBuf >>>= len;
      bitCnt -= len;
      return e >>> 5;
    };

    let out = new Uint8Array(Math.max(256, expectedSize || srcLen * 3));
    let outLen = 0;
    const grow = (extra) => {
      let cap = out.length;
      while (cap < outLen + extra) cap *= 2;
      const next = new Uint8Array(cap);
      next.set(out.subarray(0, outLen));
      out = next;
    };

    let final = 0;
    while (!final) {
      final = bits(1);
      const type = bits(2);
      if (type === 0) {
        pos -= bitCnt >> 3;
        bitBuf = 0; bitCnt = 0;
        if (pos + 4 > srcLen) throw new Error('Truncated stored block');
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        if (outLen + len > out.length) grow(len);
        out.set(src.subarray(pos, pos + len), outLen);
        outLen += len;
        pos += len;
      } else if (type === 1 || type === 2) {
        let litH = FIXED_LIT, distH = FIXED_DIST;
        if (type === 2) {
          const hlit = bits(5) + 257;
          const hdist = bits(5) + 1;
          const hclen = bits(4) + 4;
          const clLens = new Uint8Array(19);
          for (let i = 0; i < hclen; i++) clLens[CL_ORDER[i]] = bits(3);
          const clH = buildHuff(clLens);
          const lens = new Uint8Array(hlit + hdist);
          let idx = 0;
          while (idx < lens.length) {
            const sym = decode(clH);
            if (sym < 16) lens[idx++] = sym;
            else if (sym === 16) {
              const rep = bits(2) + 3, prev = idx ? lens[idx - 1] : 0;
              for (let r = 0; r < rep && idx < lens.length; r++) lens[idx++] = prev;
            } else if (sym === 17) {
              idx += bits(3) + 3;
            } else {
              idx += bits(7) + 11;
            }
          }
          litH = buildHuff(lens.subarray(0, hlit));
          distH = buildHuff(lens.subarray(hlit));
        }
        const litTable = litH.table, litMax = litH.maxBits, litMask = (1 << litMax) - 1;
        const distTable = distH.table, distMax = distH.maxBits, distMask = (1 << distMax) - 1;
        for (;;) {
          while (bitCnt < litMax && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
          const le = litTable[bitBuf & litMask];
          if (le < 0) throw new Error('Invalid deflate stream');
          const llen = le & 31;
          bitBuf >>>= llen;
          bitCnt -= llen;
          const sym = le >>> 5;
          if (sym < 256) {
            if (outLen >= out.length) grow(1);
            out[outLen++] = sym;
          } else if (sym === 256) {
            break;
          } else {
            const li = sym - 257;
            const lext = LEN_EXT[li];
            let len = LEN_BASE[li];
            if (lext) {
              while (bitCnt < lext && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
              len += bitBuf & ((1 << lext) - 1);
              bitBuf >>>= lext;
              bitCnt -= lext;
            }
            while (bitCnt < distMax && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
            const de = distTable[bitBuf & distMask];
            if (de < 0) throw new Error('Invalid deflate stream');
            const dlen = de & 31;
            bitBuf >>>= dlen;
            bitCnt -= dlen;
            const di = de >>> 5;
            const dext = DIST_EXT[di];
            let dist = DIST_BASE[di];
            if (dext) {
              while (bitCnt < dext && pos < srcLen) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; }
              dist += bitBuf & ((1 << dext) - 1);
              bitBuf >>>= dext;
              bitCnt -= dext;
            }
            if (outLen + len > out.length) grow(len);
            if (dist >= len) {
              out.copyWithin(outLen, outLen - dist, outLen - dist + len);
              outLen += len;
            } else if (dist === 1) {
              out.fill(out[outLen - 1], outLen, outLen + len);
              outLen += len;
            } else {
              for (let k = 0; k < len; k++) {
                out[outLen] = out[outLen - dist];
                outLen += 1;
              }
            }
          }
        }
      } else {
        throw new Error('Invalid deflate block type');
      }
    }
    return out.subarray(0, outLen);
  }

  function unzipEntries(bytes, filter?: (name: string) => boolean) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const files = new Map();
    let eocd = -1;
    const minOff = Math.max(0, bytes.length - 65557);
    for (let i = bytes.length - 22; i >= minOff; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    const dec = new TextDecoder();
    if (eocd >= 0) {
      let count = dv.getUint16(eocd + 10, true);
      let off = dv.getUint32(eocd + 16, true);
      if ((count === 0xffff || off === 0xffffffff) && eocd >= 20 && dv.getUint32(eocd - 20, true) === 0x07064b50) {
        const z64 = Number(dv.getBigUint64(eocd - 12, true));
        if (z64 + 56 <= bytes.length && dv.getUint32(z64, true) === 0x06064b50) {
          count = Number(dv.getBigUint64(z64 + 32, true));
          off = Number(dv.getBigUint64(z64 + 48, true));
        }
      }
      for (let i = 0; i < count && off + 46 <= bytes.length; i++) {
        if (dv.getUint32(off, true) !== 0x02014b50) break;
        const method = dv.getUint16(off + 10, true);
        let compSize = dv.getUint32(off + 20, true);
        let uncompSize = dv.getUint32(off + 24, true);
        const nameLen = dv.getUint16(off + 28, true);
        const extraLen = dv.getUint16(off + 30, true);
        const commLen = dv.getUint16(off + 32, true);
        let localOff = dv.getUint32(off + 42, true);
        const entryName = dec.decode(bytes.subarray(off + 46, off + 46 + nameLen)).replace(/^\/+/, '');
        const lowerName = entryName.toLowerCase();
        if (filter && !filter(lowerName)) {
          off += 46 + nameLen + extraLen + commLen;
          continue;
        }
        if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) {
          let e = off + 46 + nameLen;
          const eEnd = Math.min(bytes.length, e + extraLen);
          while (e + 4 <= eEnd) {
            const id = dv.getUint16(e, true), len = dv.getUint16(e + 2, true);
            if (id === 1) {
              let q = e + 4;
              const next = () => { const v = q + 8 <= eEnd ? Number(dv.getBigUint64(q, true)) : 0; q += 8; return v; };
              if (uncompSize === 0xffffffff) uncompSize = next();
              if (compSize === 0xffffffff) compSize = next();
              if (localOff === 0xffffffff) localOff = next();
              break;
            }
            e += 4 + len;
          }
        }
        off += 46 + nameLen + extraLen + commLen;
        if (localOff + 30 > bytes.length || dv.getUint32(localOff, true) !== 0x04034b50) continue;
        const lName = dv.getUint16(localOff + 26, true);
        const lExtra = dv.getUint16(localOff + 28, true);
        const dataStart = localOff + 30 + lName + lExtra;
        const raw = bytes.subarray(dataStart, Math.min(bytes.length, dataStart + compSize));
        if (method === 0) files.set(lowerName, raw);
        else if (method === 8) files.set(lowerName, inflateRaw(raw, uncompSize));
      }
    }
    return files;
  }

  function findKnotSpan(n, degree, u, knots) {
    if (u >= knots[n + 1]) return n;
    if (u <= knots[degree]) return degree;
    let low = degree, high = n + 1, mid = (low + high) >> 1;
    while (u < knots[mid] || u >= knots[mid + 1]) {
      if (u < knots[mid]) high = mid;
      else low = mid;
      mid = (low + high) >> 1;
    }
    return mid;
  }

  function basisFuns(span, u, degree, knots) {
    const N = new Float64Array(degree + 1);
    const left = new Float64Array(degree + 1);
    const right = new Float64Array(degree + 1);
    N[0] = 1;
    for (let j = 1; j <= degree; j++) {
      left[j] = u - knots[span + 1 - j];
      right[j] = knots[span + j] - u;
      let saved = 0;
      for (let r = 0; r < j; r++) {
        const denom = right[r + 1] + left[j - r];
        const temp = Math.abs(denom) > 1e-14 ? N[r] / denom : 0;
        N[r] = saved + right[r + 1] * temp;
        saved = left[j - r] * temp;
      }
      N[j] = saved;
    }
    return N;
  }

  function uniformKnots(nCtrl, degree) {
    const m = nCtrl + degree + 1;
    const knots = new Float64Array(m);
    const interior = Math.max(1, nCtrl - degree);
    for (let i = 0; i < m; i++) {
      if (i <= degree) knots[i] = 0;
      else if (i >= nCtrl) knots[i] = 1;
      else knots[i] = (i - degree) / interior;
    }
    return knots;
  }

  function evalNurbsCurve(ctrl, degree, knots, weights, segs = 24) {
    const n = ctrl.length - 1;
    if (n < 1) return ctrl;
    const p = Math.max(1, Math.min(degree || 1, n));
    const U = knots && knots.length >= n + p + 2 ? knots : uniformKnots(ctrl.length, p);
    const u0 = U[p], u1 = U[n + 1];
    if (!(u1 > u0)) return ctrl;
    const pts = [];
    for (let s = 0; s <= segs; s++) {
      const u = u0 + ((u1 - u0) * s) / segs;
      const span = findKnotSpan(n, p, u, U);
      const N = basisFuns(span, u, p, U);
      let x = 0, y = 0, z = 0, wSum = 0;
      for (let j = 0; j <= p; j++) {
        const idx = span - p + j;
        const w = (weights && Number.isFinite(weights[idx]) ? weights[idx] : 1) * N[j];
        const pt = ctrl[idx];
        x += pt[0] * w; y += pt[1] * w; z += pt[2] * w; wSum += w;
      }
      if (Math.abs(wSum) > 1e-12) pts.push([x / wSum, y / wSum, z / wSum]);
    }
    return pts;
  }

  function evalNurbsSurface(grid, degU, degV, knotsU, knotsV, weights, stepsU = 12, stepsV = 12) {
    const nV = grid.length;
    const nU = nV ? grid[0].length : 0;
    if (nU < 2 || nV < 2) return null;
    const pU = Math.max(1, Math.min(degU || 1, nU - 1));
    const pV = Math.max(1, Math.min(degV || 1, nV - 1));
    const U = knotsU && knotsU.length >= nU + pU + 1 ? knotsU : uniformKnots(nU, pU);
    const V = knotsV && knotsV.length >= nV + pV + 1 ? knotsV : uniformKnots(nV, pV);
    const u0 = U[pU], u1 = U[nU];
    const v0 = V[pV], v1 = V[nV];
    if (!(u1 > u0) || !(v1 > v0)) return grid;

    const out = [];
    for (let iv = 0; iv <= stepsV; iv++) {
      const v = v0 + ((v1 - v0) * iv) / stepsV;
      const sv = findKnotSpan(nV - 1, pV, v, V);
      const NV = basisFuns(sv, v, pV, V);
      const row = [];
      for (let iu = 0; iu <= stepsU; iu++) {
        const u = u0 + ((u1 - u0) * iu) / stepsU;
        const su = findKnotSpan(nU - 1, pU, u, U);
        const NU = basisFuns(su, u, pU, U);
        let x = 0, y = 0, z = 0, wSum = 0;
        for (let jv = 0; jv <= pV; jv++) {
          const rv = sv - pV + jv;
          const nvVal = NV[jv];
          for (let ju = 0; ju <= pU; ju++) {
            const cu = su - pU + ju;
            const wt = weights && weights[rv] && Number.isFinite(weights[rv][cu]) ? weights[rv][cu] : 1;
            const k = NU[ju] * nvVal * wt;
            const pt = grid[rv][cu];
            x += pt[0] * k; y += pt[1] * k; z += pt[2] * k; wSum += k;
          }
        }
        row.push(Math.abs(wSum) > 1e-12 ? [x / wSum, y / wSum, z / wSum] : grid[0][0]);
      }
      out.push(row);
    }
    return out;
  }

  function emitGridTriangles(grid, pIdx, faceId, triList, triFacesList) {
    if (!grid || grid.length < 2) return;
    for (let v = 0; v < grid.length - 1; v++) {
      const r0 = grid[v], r1 = grid[v + 1];
      const cols = Math.min(r0.length, r1.length);
      for (let u = 0; u < cols - 1; u++) {
        const a = r0[u], b = r0[u + 1], c = r1[u + 1], d = r1[u];
        if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 1e-7 && Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]) > 1e-7) {
          triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], pIdx);
          if (triFacesList) triFacesList.push(faceId);
        }
        if (Math.hypot(c[0] - a[0], c[1] - a[1], c[2] - a[2]) > 1e-7 && Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2]) > 1e-7) {
          triList.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], pIdx);
          if (triFacesList) triFacesList.push(faceId);
        }
      }
    }
  }

  function cleanRing3D(pts) {
    const clean = [];
    for (const p of pts || []) {
      const prev = clean[clean.length - 1];
      if (!prev || Math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2]) > 1e-6) clean.push(p);
    }
    if (clean.length > 2) {
      const first = clean[0], last = clean[clean.length - 1];
      if (Math.hypot(first[0] - last[0], first[1] - last[1], first[2] - last[2]) <= 1e-6) clean.pop();
    }
    return clean;
  }

  function signedArea2D(ring) {
    let s = 0;
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i], b = ring[(i + 1) % ring.length];
      s += a[0] * b[1] - b[0] * a[1];
    }
    return s * 0.5;
  }

  function bridgeHole2D(outer, hole) {
    let hIdx = 0;
    for (let i = 1; i < hole.length; i++) if (hole[i][0] > hole[hIdx][0]) hIdx = i;
    const M = hole[hIdx];
    const eps = 1e-8;
    const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

    let bestEdge = -1, bestX = Infinity, hitVertex = -1;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      if (Math.abs(a[1] - M[1]) <= eps && a[0] >= M[0] - eps && a[0] < bestX) {
        bestX = a[0]; bestEdge = i; hitVertex = i;
      }
      if ((a[1] > M[1] + eps && b[1] <= M[1] + eps) || (b[1] > M[1] + eps && a[1] <= M[1] + eps)) {
        const t = (M[1] - a[1]) / (b[1] - a[1]);
        const ix = a[0] + t * (b[0] - a[0]);
        if (ix >= M[0] - eps && ix < bestX) {
          bestX = ix; bestEdge = i; hitVertex = -1;
        }
      }
    }

    let bestIdx = hitVertex;
    if (bestIdx < 0 && bestEdge >= 0) {
      const a = outer[bestEdge], b = outer[(bestEdge + 1) % outer.length];
      const pIdx = a[0] >= b[0] ? bestEdge : (bestEdge + 1) % outer.length;
      const P = outer[pIdx];
      const I = [bestX, M[1]];
      bestIdx = pIdx;
      let bestAngle = Infinity, bestDist = Infinity;
      const ccw = area2(M, I, P) >= 0;
      for (let i = 0; i < outer.length; i++) {
        if (i === pIdx) continue;
        const v = outer[i];
        if (v[0] < M[0] - eps) continue;
        const prev = outer[(i - 1 + outer.length) % outer.length];
        const next = outer[(i + 1) % outer.length];
        if (area2(prev, v, next) >= -eps) continue;
        const c1 = area2(M, I, v), c2 = area2(I, P, v), c3 = area2(P, M, v);
        const inside = ccw ? (c1 >= -eps && c2 >= -eps && c3 >= -eps) : (c1 <= eps && c2 <= eps && c3 <= eps);
        if (!inside) continue;
        const ang = Math.abs(Math.atan2(v[1] - M[1], v[0] - M[0]));
        const dist = Math.hypot(v[0] - M[0], v[1] - M[1]);
        if (ang < bestAngle - eps || (Math.abs(ang - bestAngle) <= eps && dist < bestDist)) {
          bestAngle = ang; bestDist = dist; bestIdx = i;
        }
      }
    }
    if (bestIdx < 0) {
      let bestDist = Infinity;
      for (let i = 0; i < outer.length; i++) {
        const d = Math.hypot(outer[i][0] - M[0], outer[i][1] - M[1]);
        if (d < bestDist) { bestDist = d; bestIdx = i; }
      }
    }

    const merged = [];
    for (let i = 0; i <= bestIdx; i++) merged.push(outer[i]);
    for (let i = 0; i <= hole.length; i++) merged.push(hole[(hIdx + i) % hole.length]);
    for (let i = bestIdx; i < outer.length; i++) merged.push(outer[i]);
    return merged;
  }

  function triangulatePolygon3D(pts, holes = []) {
    const outer = cleanRing3D(pts);
    if (outer.length < 3) return [];
    const cleanHoles = (holes || []).map(cleanRing3D).filter((h) => h.length >= 3);
    if (outer.length === 3 && !cleanHoles.length) return [[outer[0], outer[1], outer[2]]];

    let nx = 0, ny = 0, nz = 0;
    for (let i = 0; i < outer.length; i++) {
      const a = outer[i], b = outer[(i + 1) % outer.length];
      nx += (a[1] - b[1]) * (a[2] + b[2]);
      ny += (a[2] - b[2]) * (a[0] + b[0]);
      nz += (a[0] - b[0]) * (a[1] + b[1]);
    }
    const nLen = Math.hypot(nx, ny, nz);
    if (nLen < 1e-10) {
      const tris = [];
      for (let i = 1; i + 1 < outer.length; i++) tris.push([outer[0], outer[i], outer[i + 1]]);
      return tris;
    }
    nx /= nLen; ny /= nLen; nz /= nLen;

    let ux = Math.abs(nx) < 0.9 ? 1 : 0, uy = Math.abs(nx) < 0.9 ? 0 : 1, uz = 0;
    const dot = ux * nx + uy * ny + uz * nz;
    ux -= dot * nx; uy -= dot * ny; uz -= dot * nz;
    const uLen = Math.hypot(ux, uy, uz) || 1;
    ux /= uLen; uy /= uLen; uz /= uLen;
    const vx = ny * uz - nz * uy, vy = nz * ux - nx * uz, vz = nx * uy - ny * ux;

    const p0 = outer[0];
    const proj = (p) => {
      const dx = p[0] - p0[0], dy = p[1] - p0[1], dz = p[2] - p0[2];
      return [dx * ux + dy * uy + dz * uz, dx * vx + dy * vy + dz * vz, p];
    };

    let ring2 = outer.map(proj);
    if (signedArea2D(ring2) < 0) ring2.reverse();

    if (cleanHoles.length) {
      const holeRings = cleanHoles.map((h) => {
        const r = h.map(proj);
        if (signedArea2D(r) > 0) r.reverse();
        const maxX = Math.max(...r.map((p) => p[0]));
        return { r, maxX };
      }).sort((a, b) => b.maxX - a.maxX);
      for (const h of holeRings) ring2 = bridgeHole2D(ring2, h.r);
    }

    const idx = ring2.map((_, i) => i);
    const area2 = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    const inTri = (p, a, b, c) => {
      const c1 = area2(a, b, p), c2 = area2(b, c, p), c3 = area2(c, a, p);
      return c1 >= -1e-9 && c2 >= -1e-9 && c3 >= -1e-9;
    };

    const tris = [];
    let guard = idx.length * 4;
    while (idx.length > 3 && guard-- > 0) {
      let clipped = false;
      for (let i = 0; i < idx.length; i++) {
        const i0 = idx[(i - 1 + idx.length) % idx.length];
        const i1 = idx[i];
        const i2 = idx[(i + 1) % idx.length];
        const a = ring2[i0], b = ring2[i1], c = ring2[i2];
        if (area2(a, b, c) <= 1e-9) continue;
        let hasInside = false;
        for (let j = 0; j < idx.length; j++) {
          const ij = idx[j];
          if (ij === i0 || ij === i1 || ij === i2) continue;
          const p = ring2[ij];
          if (Math.hypot(p[0] - a[0], p[1] - a[1]) < 1e-7 || Math.hypot(p[0] - b[0], p[1] - b[1]) < 1e-7 || Math.hypot(p[0] - c[0], p[1] - c[1]) < 1e-7) continue;
          if (inTri(p, a, b, c)) { hasInside = true; break; }
        }
        if (!hasInside) {
          tris.push([a[2], b[2], c[2]]);
          idx.splice(i, 1);
          clipped = true;
          break;
        }
      }
      if (!clipped) break;
    }
    if (idx.length === 3) tris.push([ring2[idx[0]][2], ring2[idx[1]][2], ring2[idx[2]][2]]);
    else if (idx.length > 3) {
      for (let i = 1; i + 1 < idx.length; i++) tris.push([ring2[idx[0]][2], ring2[idx[i]][2], ring2[idx[i + 1]][2]]);
    }
    return tris;
  }

  function parseSTL(input, name = 'model.stl') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    const isBinary = (() => {
      if (bytes.byteLength < 84) return false;
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const triCount = dv.getUint32(80, true);
      if (84 + triCount * 50 === bytes.byteLength) return true;
      const head = new TextDecoder().decode(bytes.subarray(0, Math.min(256, bytes.byteLength)));
      return !/^\s*solid\b/i.test(head) || !/\bfacet\s+normal\b/i.test(head);
    })();

    let parts = [];
    let triGroupsList = null;
    let faceRegions = false;
    const stlHints = [];

    if (isBinary) {
      const headerText = new TextDecoder().decode(bytes.subarray(0, Math.min(80, bytes.byteLength))).replace(/[^\x20-\x7e]+/g, ' ').trim();
      if (headerText) stlHints.push(headerText);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = Math.min(dv.getUint32(80, true), Math.floor((bytes.byteLength - 84) / 50));
      const positions = new Float32Array(count * 9);
      const normals = new Float32Array(count * 3);
      const triParts = new Int32Array(count);
      const useRegions = count >= 6;
      for (let i = 0; i < count; i++) {
        const off = 84 + i * 50;
        const p9 = i * 9;
        const ax = dv.getFloat32(off + 12, true), ay = dv.getFloat32(off + 16, true), az = dv.getFloat32(off + 20, true);
        const bx = dv.getFloat32(off + 24, true), by = dv.getFloat32(off + 28, true), bz = dv.getFloat32(off + 32, true);
        const cx = dv.getFloat32(off + 36, true), cy = dv.getFloat32(off + 40, true), cz = dv.getFloat32(off + 44, true);
        positions[p9] = ax; positions[p9 + 1] = ay; positions[p9 + 2] = az;
        positions[p9 + 3] = bx; positions[p9 + 4] = by; positions[p9 + 5] = bz;
        positions[p9 + 6] = cx; positions[p9 + 7] = cy; positions[p9 + 8] = cz;
        const ux = bx - ax, uy = by - ay, uz = bz - az;
        const vx = cx - ax, vy = cy - ay, vz = cz - az;
        let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
        const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
        if (len > 1e-12) { const inv = 1 / len; nx *= inv; ny *= inv; nz *= inv; }
        else { nx = 0; ny = 0; nz = 1; }
        const n3 = i * 3;
        normals[n3] = nx; normals[n3 + 1] = ny; normals[n3 + 2] = nz;
        if (useRegions) {
          const abx = nx < 0 ? -nx : nx, aby = ny < 0 ? -ny : ny, abz = nz < 0 ? -nz : nz;
          if (abz >= abx && abz >= aby) triParts[i] = nz >= 0 ? 0 : 1;
          else if (aby >= abx) triParts[i] = ny >= 0 ? 2 : 3;
          else triParts[i] = nx >= 0 ? 4 : 5;
        }
      }
      parts = useRegions ? STL_REGION_DEFS.map((d) => ({ ...d })) : [{ id: 'stl-solid', name: 'Solid', color: partColor(0) }];
      faceRegions = parts.length > 1;
      triGroupsList = stlShellGroupsPositions(positions, count);
      const sourceProgram = detectSourceProgram(stlHints, { name, format: 'STL' });
      return finalizeScene({ mode: '3d', format: 'STL', parts, positions, normals, triParts, triGroupsList, sourceProgram, surface: { faceRegions } });
    }

    // Fast byte-level ASCII STL scanner (avoids full-file UTF-16 decode, .split(), regexes, and JS object arrays).
    const len = bytes.length;
    let posCap = Math.max(1024, Math.min(1 << 20, ((len / 180) | 0) * 9));
    let posBuf = new Float32Array(posCap);
    let partCap = Math.max(128, (posCap / 9) | 0);
    let partBuf = new Int32Array(partCap);
    let triCount = 0;
    let currentPart = -1;
    let vCount = 0;
    let v0x = 0, v0y = 0, v0z = 0, v1x = 0, v1y = 0, v1z = 0;
    const dec = new TextDecoder();
    let fp = 0;
    const parseAsciiFloat = (end: number): number => {
      let i = fp;
      while (i < end && bytes[i] <= 32) i++;
      if (i >= end) { fp = i; return NaN; }
      const tokStart = i;
      let sign = 1;
      if (bytes[i] === 45) { sign = -1; i++; }
      else if (bytes[i] === 43) i++;
      let val = 0, digits = 0;
      while (i < end) {
        const d = bytes[i] - 48;
        if (d < 0 || d > 9) break;
        val = val * 10 + d; digits++; i++;
      }
      if (i < end && bytes[i] === 46) {
        i++;
        let scale = 0.1;
        while (i < end) {
          const d = bytes[i] - 48;
          if (d < 0 || d > 9) break;
          val += d * scale; scale *= 0.1; digits++; i++;
        }
      }
      if (!digits) {
        while (i < end && bytes[i] > 32) i++;
        fp = i;
        return Number(dec.decode(bytes.subarray(tokStart, i)));
      }
      if (i < end && (bytes[i] === 101 || bytes[i] === 69)) {
        i++;
        let esign = 1;
        if (i < end && bytes[i] === 45) { esign = -1; i++; }
        else if (i < end && bytes[i] === 43) i++;
        let exp = 0;
        while (i < end) {
          const d = bytes[i] - 48;
          if (d < 0 || d > 9) break;
          exp = exp * 10 + d; i++;
        }
        val *= Math.pow(10, esign * exp);
      }
      while (i < end && bytes[i] > 32) i++;
      fp = i;
      return sign * val;
    };
    let cursor = 0;
    while (cursor < len) {
      let nl = cursor;
      while (nl < len && bytes[nl] !== 10) nl++;
      let s = cursor, e = nl;
      cursor = nl + 1;
      if (e > s && bytes[e - 1] === 13) e--;
      while (s < e && bytes[s] <= 32) s++;
      if (s >= e) continue;
      const b0 = bytes[s] | 32;
      if (b0 === 118 /* v */ && s + 6 < e
        && (bytes[s + 1] | 32) === 101 && (bytes[s + 2] | 32) === 114
        && (bytes[s + 3] | 32) === 116 && (bytes[s + 4] | 32) === 101
        && (bytes[s + 5] | 32) === 120 && bytes[s + 6] <= 32) {
        fp = s + 6;
        const x = parseAsciiFloat(e), y = parseAsciiFloat(e), z = parseAsciiFloat(e);
        if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
          if (vCount === 0) { v0x = x; v0y = y; v0z = z; vCount = 1; }
          else if (vCount === 1) { v1x = x; v1y = y; v1z = z; vCount = 2; }
          else {
            if (currentPart < 0) {
              currentPart = 0;
              parts.push({ id: 'solid-1', name: name.replace(/\.[^.]+$/, '') || 'Solid', color: partColor(0) });
            }
            const o = triCount * 9;
            if (o + 9 > posCap) {
              posCap *= 2;
              const next = new Float32Array(posCap);
              next.set(posBuf.subarray(0, o));
              posBuf = next;
            }
            if (triCount >= partCap) {
              partCap *= 2;
              const next = new Int32Array(partCap);
              next.set(partBuf.subarray(0, triCount));
              partBuf = next;
            }
            posBuf[o] = v0x; posBuf[o + 1] = v0y; posBuf[o + 2] = v0z;
            posBuf[o + 3] = v1x; posBuf[o + 4] = v1y; posBuf[o + 5] = v1z;
            posBuf[o + 6] = x; posBuf[o + 7] = y; posBuf[o + 8] = z;
            partBuf[triCount++] = currentPart;
            vCount = 0;
          }
        }
      } else if (b0 === 115 /* s */ && s + 5 <= e
        && (bytes[s + 1] | 32) === 111 && (bytes[s + 2] | 32) === 108
        && (bytes[s + 3] | 32) === 105 && (bytes[s + 4] | 32) === 100
        && (s + 5 === e || bytes[s + 5] <= 32)) {
        const rawHeader = dec.decode(bytes.subarray(s + 5, e)).trim();
        if (rawHeader && stlHints.length < 4) stlHints.push(rawHeader);
        const solidName = rawHeader || `Solid ${parts.length + 1}`;
        currentPart = parts.length;
        parts.push({ id: `solid-${currentPart + 1}`, name: solidName, color: '' });
      } else if (b0 === 101 /* e */ && s + 8 <= e
        && (bytes[s + 1] | 32) === 110 && (bytes[s + 2] | 32) === 100
        && (bytes[s + 3] | 32) === 102 && (bytes[s + 4] | 32) === 97
        && (bytes[s + 5] | 32) === 99 && (bytes[s + 6] | 32) === 101
        && (bytes[s + 7] | 32) === 116 && (s + 8 === e || bytes[s + 8] <= 32)) {
        vCount = 0;
      }
    }
    const positions = posBuf.subarray(0, triCount * 9).slice();
    const triParts = partBuf.subarray(0, triCount).slice();
    let normals = null;
    if (parts.length <= 1) {
      normals = new Float32Array(triCount * 3);
      parts = segmentSingleStlPositions(positions, normals, triParts, triCount);
      faceRegions = parts.length > 1;
      triGroupsList = stlShellGroupsPositions(positions, triCount);
    }

    const sourceProgram = detectSourceProgram(stlHints, { name, format: 'STL' });
    return finalizeScene({ mode: '3d', format: 'STL', parts, positions, normals, triParts, triGroupsList, sourceProgram, surface: { faceRegions } });
  }

  function objReader(name) {
    let vertCap = 3072, vertLen = 0, verts = new Float32Array(vertCap);
    let uvCap = 2048, uvLen = 0, uvTable = new Float32Array(uvCap);
    let nrmCap = 3072, nrmLen = 0, normalTable = new Float32Array(nrmCap);
    let colCap = 3072, colLen = 0, colorTable = new Uint8Array(colCap);

    let triCap = 1024, triCount = 0;
    let posBuf = new Float32Array(triCap * 9);
    let triPartsBuf = new Int32Array(triCap);
    let triUvCap = 0, triUvLen = 0, triUvs = new Float32Array(0);
    let triNrmCap = 0, triNrmLen = 0, triNormals = new Float32Array(0);
    let triColCap = 0, triColLen = 0, triColors = new Uint8Array(0);
    let wireCap = 0, wireLen = 0, wireEdges = new Float32Array(0);

    const edges = [];
    const parts = [];
    const partByName = new Map();
    const keyshotGroups = new Map();
    const objHints = [];
    let hasUv = false, hasNormal = false, hasQuad = false;
    let keyshot = false;
    let currentPart = -1;

    const growF32 = (arr: Float32Array, used: number, need: number) => {
      let cap = arr.length || 1024;
      while (cap < used + need) cap *= 2;
      const next = new Float32Array(cap);
      if (used) next.set(arr.subarray(0, used));
      return next;
    };
    const growU8 = (arr: Uint8Array, used: number, need: number) => {
      let cap = arr.length || 1024;
      while (cap < used + need) cap *= 2;
      const next = new Uint8Array(cap);
      if (used) next.set(arr.subarray(0, used));
      return next;
    };

    const ensurePart = (label) => {
      const clean = (label || '').trim() || 'Default';
      const hit = partByName.get(clean);
      if (hit !== undefined) return hit;
      const idx = parts.length;
      parts.push({ id: `obj-${idx + 1}`, name: clean, color: '' });
      partByName.set(clean, idx);
      return idx;
    };

    const resolveOff = (index: number, tableLen: number, size: number) => {
      if (!index) return -1;
      const offset = index < 0 ? tableLen + index * size : (index - 1) * size;
      return offset >= 0 && offset < tableLen ? offset : -1;
    };

    let polyCap = 16;
    let polyV = new Int32Array(polyCap);
    let polyVt = new Int32Array(polyCap);
    let polyVn = new Int32Array(polyCap);
    let polyVc = new Int32Array(polyCap);

    const pushTriIdx = (va: number, vta: number, vna: number, vca: number, vb: number, vtb: number, vnb: number, vcb: number, vc: number, vtc: number, vnc: number, vcc: number, part: number) => {
      if (triCount >= triCap) {
        triCap *= 2;
        const nextPos = new Float32Array(triCap * 9);
        nextPos.set(posBuf.subarray(0, triCount * 9));
        posBuf = nextPos;
        const nextParts = new Int32Array(triCap);
        nextParts.set(triPartsBuf.subarray(0, triCount));
        triPartsBuf = nextParts;
      }
      const p9 = triCount * 9;
      posBuf[p9] = verts[va]; posBuf[p9 + 1] = verts[va + 1]; posBuf[p9 + 2] = verts[va + 2];
      posBuf[p9 + 3] = verts[vb]; posBuf[p9 + 4] = verts[vb + 1]; posBuf[p9 + 5] = verts[vb + 2];
      posBuf[p9 + 6] = verts[vc]; posBuf[p9 + 7] = verts[vc + 1]; posBuf[p9 + 8] = verts[vc + 2];
      triPartsBuf[triCount] = part;
      if (uvLen || hasUv) {
        if (!hasUv) {
          hasUv = true;
          triUvLen = triCount * 6;
          triUvCap = Math.max(2048, (triCount + 64) * 6);
          triUvs = new Float32Array(triUvCap);
        }
        if (triUvLen + 6 > triUvCap) { triUvs = growF32(triUvs, triUvLen, 6); triUvCap = triUvs.length; }
        triUvs[triUvLen] = vta >= 0 ? uvTable[vta] : 0; triUvs[triUvLen + 1] = vta >= 0 ? 1 - uvTable[vta + 1] : 0;
        triUvs[triUvLen + 2] = vtb >= 0 ? uvTable[vtb] : 0; triUvs[triUvLen + 3] = vtb >= 0 ? 1 - uvTable[vtb + 1] : 0;
        triUvs[triUvLen + 4] = vtc >= 0 ? uvTable[vtc] : 0; triUvs[triUvLen + 5] = vtc >= 0 ? 1 - uvTable[vtc + 1] : 0;
        triUvLen += 6;
      }
      if (nrmLen || hasNormal) {
        if (!hasNormal) {
          hasNormal = true;
          triNrmLen = triCount * 9;
          triNrmCap = Math.max(3072, (triCount + 64) * 9);
          triNormals = new Float32Array(triNrmCap);
        }
        if (triNrmLen + 9 > triNrmCap) { triNormals = growF32(triNormals, triNrmLen, 9); triNrmCap = triNormals.length; }
        triNormals[triNrmLen] = vna >= 0 ? normalTable[vna] : 0; triNormals[triNrmLen + 1] = vna >= 0 ? normalTable[vna + 1] : 0; triNormals[triNrmLen + 2] = vna >= 0 ? normalTable[vna + 2] : 0;
        triNormals[triNrmLen + 3] = vnb >= 0 ? normalTable[vnb] : 0; triNormals[triNrmLen + 4] = vnb >= 0 ? normalTable[vnb + 1] : 0; triNormals[triNrmLen + 5] = vnb >= 0 ? normalTable[vnb + 2] : 0;
        triNormals[triNrmLen + 6] = vnc >= 0 ? normalTable[vnc] : 0; triNormals[triNrmLen + 7] = vnc >= 0 ? normalTable[vnc + 1] : 0; triNormals[triNrmLen + 8] = vnc >= 0 ? normalTable[vnc + 2] : 0;
        triNrmLen += 9;
      }
      if (colLen) {
        if (triColLen + 12 > triColCap) { triColors = growU8(triColors, triColLen, 12); triColCap = triColors.length; }
        triColors[triColLen] = vca >= 0 ? colorTable[vca] : 255; triColors[triColLen + 1] = vca >= 0 ? colorTable[vca + 1] : 255; triColors[triColLen + 2] = vca >= 0 ? colorTable[vca + 2] : 255; triColors[triColLen + 3] = 255;
        triColors[triColLen + 4] = vcb >= 0 ? colorTable[vcb] : 255; triColors[triColLen + 5] = vcb >= 0 ? colorTable[vcb + 1] : 255; triColors[triColLen + 6] = vcb >= 0 ? colorTable[vcb + 2] : 255; triColors[triColLen + 7] = 255;
        triColors[triColLen + 8] = vcc >= 0 ? colorTable[vcc] : 255; triColors[triColLen + 9] = vcc >= 0 ? colorTable[vcc + 1] : 255; triColors[triColLen + 10] = vcc >= 0 ? colorTable[vcc + 2] : 255; triColors[triColLen + 11] = 255;
        triColLen += 12;
      }
      triCount += 1;
    };

    let cp = 0;
    const parseStrFloat = (s: string, end: number): number => {
      let i = cp;
      while (i < end && s.charCodeAt(i) <= 32) i++;
      if (i >= end) { cp = i; return NaN; }
      const tokStart = i;
      let sign = 1;
      const c0 = s.charCodeAt(i);
      if (c0 === 45) { sign = -1; i++; }
      else if (c0 === 43) i++;
      let val = 0, digits = 0;
      while (i < end) {
        const d = s.charCodeAt(i) - 48;
        if (d < 0 || d > 9) break;
        val = val * 10 + d; digits++; i++;
      }
      if (i < end && s.charCodeAt(i) === 46) {
        i++;
        let scale = 0.1;
        while (i < end) {
          const d = s.charCodeAt(i) - 48;
          if (d < 0 || d > 9) break;
          val += d * scale; scale *= 0.1; digits++; i++;
        }
      }
      if (!digits) {
        while (i < end && s.charCodeAt(i) > 32) i++;
        cp = i;
        return Number(s.slice(tokStart, i));
      }
      if (i < end) {
        const ec = s.charCodeAt(i);
        if (ec === 101 || ec === 69) {
          i++;
          let esign = 1;
          if (i < end && s.charCodeAt(i) === 45) { esign = -1; i++; }
          else if (i < end && s.charCodeAt(i) === 43) i++;
          let exp = 0;
          while (i < end) {
            const d = s.charCodeAt(i) - 48;
            if (d < 0 || d > 9) break;
            exp = exp * 10 + d; i++;
          }
          val *= Math.pow(10, esign * exp);
        }
      }
      while (i < end && s.charCodeAt(i) > 32) i++;
      cp = i;
      return sign * val;
    };

    const parseStrInt = (s: string, end: number): number => {
      let i = cp;
      let sign = 1;
      if (i < end && s.charCodeAt(i) === 45) { sign = -1; i++; }
      else if (i < end && s.charCodeAt(i) === 43) i++;
      let val = 0, digits = 0;
      while (i < end) {
        const d = s.charCodeAt(i) - 48;
        if (d < 0 || d > 9) break;
        val = val * 10 + d; digits++; i++;
      }
      cp = i;
      return digits ? sign * val : 0;
    };

    const readSlice = (src: string, lineStart: number, lineEnd: number) => {
      let s = lineStart, e = lineEnd;
      if (e > s && src.charCodeAt(e - 1) === 13) e--;
      while (s < e && src.charCodeAt(s) <= 32) s++;
      if (s >= e) return;
      const c0 = src.charCodeAt(s);
      if (c0 === 35 /* # */) {
        if (!keyshot && s === lineStart && src.startsWith('# OBJ Export by Luxion KeyShot', s)) {
          const nextCh = s + 30 < e ? src.charCodeAt(s + 30) : 32;
          if (nextCh <= 32 || (nextCh < 48 || (nextCh > 57 && nextCh < 65) || (nextCh > 90 && nextCh < 97 && nextCh !== 95) || nextCh > 122)) keyshot = true;
        }
        if (objHints.length < 24) {
          let p = s;
          while (p < e && src.charCodeAt(p) === 35) p++;
          while (p < e && src.charCodeAt(p) <= 32) p++;
          let pe = e;
          while (pe > p && src.charCodeAt(pe - 1) <= 32) pe--;
          if (pe > p) objHints.push(src.slice(p, pe));
        }
        return;
      }
      // Bounded scan within [s, e) only — never scan past lineEnd!
      for (let k = s + 1; k < e; k++) {
        if (src.charCodeAt(k) === 35) { e = k; break; }
      }
      while (e > s && src.charCodeAt(e - 1) <= 32) e--;
      if (s >= e) return;

      const c1 = s + 1 < e ? src.charCodeAt(s + 1) : 0;
      if (c0 === 118 /* v */) {
        if (c1 <= 32) {
          cp = s + 1;
          const x = parseStrFloat(src, e), y = parseStrFloat(src, e), z = parseStrFloat(src, e);
          if (!Number.isNaN(z)) {
            if (vertLen + 3 > vertCap) { verts = growF32(verts, vertLen, 3); vertCap = verts.length; }
            verts[vertLen] = x; verts[vertLen + 1] = y; verts[vertLen + 2] = z;
            vertLen += 3;
            while (cp < e && src.charCodeAt(cp) <= 32) cp++;
            if (cp < e && (colLen || vertLen === 3)) {
              const r = parseStrFloat(src, e), g = parseStrFloat(src, e), b = parseStrFloat(src, e);
              if (!Number.isNaN(b)) {
                if (colLen + 3 > colCap) { colorTable = growU8(colorTable, colLen, 3); colCap = colorTable.length; }
                colorTable[colLen] = Math.max(0, Math.min(255, Math.round(r * 255)));
                colorTable[colLen + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
                colorTable[colLen + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
                colLen += 3;
              }
            }
          }
          return;
        }
        if (c1 === 116 /* vt */ && s + 2 < e && src.charCodeAt(s + 2) <= 32) {
          cp = s + 2;
          const u = parseStrFloat(src, e), v = parseStrFloat(src, e);
          if (uvLen + 2 > uvCap) { uvTable = growF32(uvTable, uvLen, 2); uvCap = uvTable.length; }
          uvTable[uvLen] = u || 0; uvTable[uvLen + 1] = v || 0;
          uvLen += 2;
          return;
        }
        if (c1 === 110 /* vn */ && s + 2 < e && src.charCodeAt(s + 2) <= 32) {
          cp = s + 2;
          const nx = parseStrFloat(src, e), ny = parseStrFloat(src, e), nz = parseStrFloat(src, e);
          if (nrmLen + 3 > nrmCap) { normalTable = growF32(normalTable, nrmLen, 3); nrmCap = normalTable.length; }
          normalTable[nrmLen] = nx || 0; normalTable[nrmLen + 1] = ny || 0; normalTable[nrmLen + 2] = nz || 0;
          nrmLen += 3;
          return;
        }
        return;
      }
      if (c0 === 102 /* f */ && c1 <= 32) {
        if (currentPart < 0) currentPart = ensurePart(name.replace(/\.[^.]+$/, '') || 'Mesh');
        let p = s + 1, pn = 0;
        while (p < e) {
          while (p < e && src.charCodeAt(p) <= 32) p++;
          if (p >= e) break;
          let tokEnd = p;
          while (tokEnd < e && src.charCodeAt(tokEnd) > 32) tokEnd++;
          cp = p;
          const vi = parseStrInt(src, tokEnd);
          const vo = resolveOff(vi, vertLen, 3);
          if (vo >= 0) {
            let vti = 0, vni = 0;
            if (cp < tokEnd && src.charCodeAt(cp) === 47 /* / */) {
              cp++;
              vti = parseStrInt(src, tokEnd);
              if (cp < tokEnd && src.charCodeAt(cp) === 47) {
                cp++;
                vni = parseStrInt(src, tokEnd);
              }
            }
            if (pn >= polyCap) {
              polyCap *= 2;
              const growI32 = (a: Int32Array) => { const n = new Int32Array(polyCap); n.set(a); return n; };
              polyV = growI32(polyV); polyVt = growI32(polyVt); polyVn = growI32(polyVn); polyVc = growI32(polyVc);
            }
            polyV[pn] = vo;
            polyVt[pn] = vti ? resolveOff(vti, uvLen, 2) : -1;
            polyVn[pn] = vni ? resolveOff(vni, nrmLen, 3) : -1;
            polyVc[pn] = colLen ? resolveOff(vi, colLen, 3) : -1;
            pn++;
          }
          p = tokEnd;
        }
        if (pn === 3) {
          pushTriIdx(polyV[0], polyVt[0], polyVn[0], polyVc[0], polyV[1], polyVt[1], polyVn[1], polyVc[1], polyV[2], polyVt[2], polyVn[2], polyVc[2], currentPart);
        } else if (pn === 4) {
          pushTriIdx(polyV[0], polyVt[0], polyVn[0], polyVc[0], polyV[1], polyVt[1], polyVn[1], polyVc[1], polyV[2], polyVt[2], polyVn[2], polyVc[2], currentPart);
          pushTriIdx(polyV[0], polyVt[0], polyVn[0], polyVc[0], polyV[2], polyVt[2], polyVn[2], polyVc[2], polyV[3], polyVt[3], polyVn[3], polyVc[3], currentPart);
        } else if (pn > 4) {
          const polyPts = new Array(pn);
          for (let i = 0; i < pn; i++) {
            const vo = polyV[i];
            const pt: any = [verts[vo], verts[vo + 1], verts[vo + 2]];
            pt._i = i;
            polyPts[i] = pt;
          }
          for (const [a, b, c] of triangulatePolygon3D(polyPts)) {
            const ia = a._i, ib = b._i, ic = c._i;
            pushTriIdx(polyV[ia], polyVt[ia], polyVn[ia], polyVc[ia], polyV[ib], polyVt[ib], polyVn[ib], polyVc[ib], polyV[ic], polyVt[ic], polyVn[ic], polyVc[ic], currentPart);
          }
        }
        if (pn > 3) hasQuad = true;
        if (pn >= 3 && wireLen < 9000000) {
          for (let i = 0; i < pn; i++) {
            const oa = polyV[i], ob = polyV[(i + 1) % pn];
            const ax = verts[oa], ay = verts[oa + 1], az = verts[oa + 2];
            const bx = verts[ob], by = verts[ob + 1], bz = verts[ob + 2];
            if (ax < bx || (ax === bx && (ay < by || (ay === by && az < bz)))) {
              if (wireLen + 6 > wireCap) { wireEdges = growF32(wireEdges, wireLen, 6); wireCap = wireEdges.length; }
              wireEdges[wireLen] = ax; wireEdges[wireLen + 1] = ay; wireEdges[wireLen + 2] = az;
              wireEdges[wireLen + 3] = bx; wireEdges[wireLen + 4] = by; wireEdges[wireLen + 5] = bz;
              wireLen += 6;
            }
          }
        }
        return;
      }
      if ((c0 === 111 /* o */ || c0 === 103 /* g */) && c1 <= 32) {
        let p = s + 1;
        while (p < e && src.charCodeAt(p) <= 32) p++;
        let label = p < e ? src.slice(p, e).replace(/\s+/g, ' ') : `Part ${parts.length + 1}`;
        if (keyshot && c0 === 103) {
          const count = (keyshotGroups.get(label) || 0) + 1;
          keyshotGroups.set(label, count);
          if (count > 1) label += ` ${count}`;
        }
        currentPart = ensurePart(label);
        return;
      }
      if (c0 === 117 /* u */ && s + 6 < e && src.startsWith('usemtl', s) && src.charCodeAt(s + 6) <= 32) {
        let p = s + 6;
        while (p < e && src.charCodeAt(p) <= 32) p++;
        let tokEnd = p;
        while (tokEnd < e && src.charCodeAt(tokEnd) > 32) tokEnd++;
        if (currentPart >= 0) {
          const keyshotColor = /^color:(\d+):(\d+):(\d+)$/.exec(src.slice(p, tokEnd));
          if (keyshotColor) { parts[currentPart].color = rgbHex(Number(keyshotColor[1]), Number(keyshotColor[2]), Number(keyshotColor[3])); return; }
          if (parts.length > 1) return;
        }
        const label = p < e ? src.slice(p, e).replace(/\s+/g, ' ') : `Part ${parts.length + 1}`;
        currentPart = ensurePart(label);
        return;
      }
      if (c0 === 108 /* l */ && c1 <= 32) {
        if (currentPart < 0) currentPart = ensurePart('Wireframe');
        const pts = [];
        let p = s + 1;
        while (p < e) {
          while (p < e && src.charCodeAt(p) <= 32) p++;
          if (p >= e) break;
          let tokEnd = p;
          while (tokEnd < e && src.charCodeAt(tokEnd) > 32) tokEnd++;
          cp = p;
          const vi = parseStrInt(src, tokEnd);
          const vo = resolveOff(vi, vertLen, 3);
          if (vo >= 0) pts.push([verts[vo], verts[vo + 1], verts[vo + 2]]);
          p = tokEnd;
        }
        if (pts.length >= 2) edges.push({ part: currentPart, points: pts });
      }
    };

    const read = (raw: string) => readSlice(raw, 0, raw.length);
    const readText = (src: string) => {
      let at = 0;
      const n = src.length;
      while (at < n) {
        let nl = src.indexOf('\n', at);
        if (nl < 0) nl = n;
        readSlice(src, at, nl);
        at = nl + 1;
      }
    };

    return { read, readText, finish() {
      verts = new Float32Array(0);
      const positions = posBuf.subarray(0, triCount * 9).slice();
      const triParts = triPartsBuf.subarray(0, triCount).slice();
      let normals = null;
      const faceRegions = parts.length <= 1 && triCount >= 6;
      if (faceRegions) {
        normals = new Float32Array(triCount * 3);
        parts.splice(0, parts.length, ...segmentSingleStlPositions(positions, normals, triParts, triCount));
      }
      const sourceProgram = detectSourceProgram(objHints, { name, format: 'OBJ' });
      return finalizeScene({ mode: '3d', format: 'OBJ', parts, positions, normals, triParts, edges, sourceProgram, surface: {
        faceRegions,
        ...(hasUv ? { uvs: triUvs.subarray(0, triUvLen).slice() } : {}),
        ...(hasNormal ? { vertexNormals: triNormals.subarray(0, triNrmLen).slice() } : {}),
        ...(triColLen ? { vertexColors: triColors.subarray(0, triColLen).slice() } : {}),
        ...(hasQuad ? { wireEdges: wireEdges.subarray(0, wireLen).slice() } : {}),
      } });
    } };
  }

  function parseOBJ(text, name = 'model.obj') {
    const obj = objReader(name);
    obj.readText(String(text || ''));
    return obj.finish();
  }

  async function parseOBJStream(stream, name) {
    const obj = objReader(name);
    let tail = '';
    const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = tail ? tail + value : value;
        const lastNl = text.lastIndexOf('\n');
        if (lastNl < 0) { tail = text; continue; }
        obj.readText(text.slice(0, lastNl));
        tail = text.slice(lastNl + 1);
      }
    } finally {
      reader.releaseLock();
    }
    if (tail) obj.read(tail);
    return obj.finish();
  }

  const MF_WANTED_ZIP = (k: string) => k.endsWith('.model') || (k.startsWith('metadata/') && (k.endsWith('.json') || k.endsWith('.config')));
  const MF_PAINT_SHARE = new Float64Array(24);

  function parse3MF(input, name = 'model.3mf') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    const dec = new TextDecoder();
    const files = bytes[0] === 0x50 && bytes[1] === 0x4b ? unzipEntries(bytes, MF_WANTED_ZIP) : new Map([['3d/3dmodel.model', bytes]]);
    const modelTexts = [];
    for (const [k, v] of files) {
      if (!k.endsWith('.model')) continue;
      // Slicer exports can carry a >500 MB model XML; a JS string cannot hold that.
      if (v.length > 0x1f000000) throw new Error(`3MF model is too large to preview (${Math.round(v.length / 1048576)} MB of XML)`);
      modelTexts.push({ path: k, xml: dec.decode(v) });
    }
    if (!modelTexts.length) throw new Error('3MF archive contains no .model geometry');

    let unit = 'mm';
    const unitMap = { millimeter: 'mm', centimetre: 'cm', centimeter: 'cm', meter: 'm', metre: 'm', inch: 'in', foot: 'ft', micron: 'µm' };
    const colorGroups = new Map();
    const objects = new Map();
    const buildItems = [];
    const mfHints = [];
    for (const k of files.keys()) {
      if (/^metadata\/plate_\d+\.json$/i.test(k) || /^metadata\/project_settings\.config$/i.test(k)) {
        try {
          const cfg = dec.decode(files.get(k).subarray(0, Math.min(4096, files.get(k).length)));
          if (cfg) mfHints.push(cfg.slice(0, 512));
        } catch {   }
      }
    }

    const print = readPrintSettings((key) => (files.has(key) ? dec.decode(files.get(key)) : ''));
    const filamentColor = (slot) => print?.filaments?.[slot - 1]?.color || '';
    let paintedTris = 0;
    const attrCache = new Map<string, RegExp>();
    const attr = (tag, key) => {
      let re = attrCache.get(key);
      if (!re) {
        re = new RegExp(`(?:^|\\s)${key}\\s*=\\s*["']([^"']*)["']`, 'i');
        attrCache.set(key, re);
      }
      const m = re.exec(tag);
      return m ? m[1] : '';
    };
    const parseColor = (raw) => {
      const m = /^#([0-9a-f]{6})/i.exec(String(raw || '').trim());
      return m ? `#${m[1].toLowerCase()}` : '';
    };
    const parseMat34 = (raw) => {
      const v = String(raw || '').trim().split(/\s+/).map(Number);
      if (v.length !== 12 || v.some((n) => !Number.isFinite(n))) return null;
      return v;
    };

    for (const { path: mPath, xml } of modelTexts) {
      const uMatch = /<model\b[^>]*\bunit\s*=\s*["']([^"']+)["']/i.exec(xml);
      if (uMatch) unit = unitMap[uMatch[1].toLowerCase()] || unit;
      const metaRe = /<metadata\b([^>]*)>([\s\S]*?)<\/metadata>/gi;
      let metaM;
      while ((metaM = metaRe.exec(xml.slice(0, Math.min(32768, xml.length))))) {
        const mName = attr(metaM[1], 'name').toLowerCase();
        const mVal = String(metaM[2] || '').trim();
        if (mVal && (!mName || /application|software|generator|producer|slicer|designer|title/.test(mName))) {
          mfHints.push(mVal);
        }
      }

      const matRe = /<(?:basematerials|m:colorgroup|colorgroup)\b([^>]*)>([\s\S]*?)<\/(?:basematerials|m:colorgroup|colorgroup)>/gi;
      let mm;
      while ((mm = matRe.exec(xml))) {
        const gid = `${mPath}:${attr(mm[1], 'id')}`;
        const cols = [];
        const cRe = /<(?:base|m:color|color)\b([^>]*)\/?>/gi;
        let cm;
        while ((cm = cRe.exec(mm[2]))) {
          const hex = parseColor(attr(cm[1], 'displaycolor') || attr(cm[1], 'color'));
          cols.push(hex || partColor(cols.length));
        }
        colorGroups.set(gid, cols);
      }

      // Scan <object ...>...</object> without regex backtracking over huge mesh bodies.
      let objPos = 0;
      const xmlLen = xml.length;
      while (objPos < xmlLen) {
        const open = xml.indexOf('<object', objPos);
        if (open < 0) break;
        const afterTag = xml.charCodeAt(open + 7);
        if (afterTag > 32 && afterTag !== 62 && afterTag !== 47) { objPos = open + 7; continue; }
        const openEnd = xml.indexOf('>', open + 7);
        if (openEnd < 0) break;
        const close = xml.indexOf('</object>', openEnd + 1);
        if (close < 0) break;
        objPos = close + 9;
        const attrs = xml.slice(open + 7, openEnd);
        const id = attr(attrs, 'id');
        if (!id) continue;
        const objName = attr(attrs, 'name') || `Object ${id}`;
        const pid = attr(attrs, 'pid');
        const pindex = Number(attr(attrs, 'pindex') || 0);

        let vCap = 1024, vCount = 0, verts = new Float64Array(vCap * 3);
        const vStart = xml.indexOf('<vertices', openEnd + 1);
        if (vStart >= 0 && vStart < close) {
          const vEnd = xml.indexOf('</vertices>', vStart);
          const vLim = vEnd >= 0 && vEnd < close ? vEnd : close;
          let p = vStart;
          while (p < vLim) {
            const tagAt = xml.indexOf('<vertex', p);
            if (tagAt < 0 || tagAt >= vLim) break;
            const gt = xml.indexOf('>', tagAt + 7);
            if (gt < 0 || gt > vLim) break;
            let vx = NaN, vy = NaN, vz = NaN;
            let i = tagAt + 7;
            while (i < gt) {
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              if (i >= gt || xml.charCodeAt(i) === 47) break;
              const ks = i;
              while (i < gt && xml.charCodeAt(i) > 32 && xml.charCodeAt(i) !== 61) i++;
              const ke = i;
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              if (i >= gt || xml.charCodeAt(i) !== 61) break;
              i++;
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              const q = xml.charCodeAt(i);
              if (q !== 34 && q !== 39) break;
              i++;
              const vs = i;
              while (i < gt && xml.charCodeAt(i) !== q) i++;
              const ve = i;
              if (i < gt) i++;
              if (ke - ks === 1) {
                const kch = xml.charCodeAt(ks) | 32;
                if (kch === 120 || kch === 121 || kch === 122) {
                  let fi = vs, fsign = 1;
                  while (fi < ve && xml.charCodeAt(fi) <= 32) fi++;
                  if (fi < ve && xml.charCodeAt(fi) === 45) { fsign = -1; fi++; }
                  else if (fi < ve && xml.charCodeAt(fi) === 43) fi++;
                  let fval = 0, fdig = 0;
                  while (fi < ve) { const d = xml.charCodeAt(fi) - 48; if (d < 0 || d > 9) break; fval = fval * 10 + d; fdig++; fi++; }
                  if (fi < ve && xml.charCodeAt(fi) === 46) {
                    fi++;
                    let sc = 0.1;
                    while (fi < ve) { const d = xml.charCodeAt(fi) - 48; if (d < 0 || d > 9) break; fval += d * sc; sc *= 0.1; fdig++; fi++; }
                  }
                  if (fi < ve && (xml.charCodeAt(fi) === 101 || xml.charCodeAt(fi) === 69)) {
                    fval = Number(xml.slice(vs, ve)); fsign = 1;
                  } else if (!fdig) {
                    fval = Number(xml.slice(vs, ve)); fsign = 1;
                  }
                  const num = fsign * fval;
                  if (kch === 120) vx = num;
                  else if (kch === 121) vy = num;
                  else vz = num;
                }
              }
            }
            if (vCount >= vCap) {
              vCap *= 2;
              const next = new Float64Array(vCap * 3);
              next.set(verts.subarray(0, vCount * 3));
              verts = next;
            }
            const o = vCount * 3;
            verts[o] = vx; verts[o + 1] = vy; verts[o + 2] = vz;
            vCount++;
            p = gt + 1;
          }
        }

        let tCap = 1024, tCount = 0, tris = new Int32Array(tCap * 3);
        let triPaints: string[] | null = null;
        const tStart = xml.indexOf('<triangles', openEnd + 1);
        if (tStart >= 0 && tStart < close) {
          const tEnd = xml.indexOf('</triangles>', tStart);
          const tLim = tEnd >= 0 && tEnd < close ? tEnd : close;
          let p = tStart;
          const defaultColList = pid ? colorGroups.get(`${mPath}:${pid}`) : null;
          while (p < tLim) {
            const tagAt = xml.indexOf('<triangle', p);
            if (tagAt < 0 || tagAt >= tLim) break;
            const gt = xml.indexOf('>', tagAt + 9);
            if (gt < 0 || gt > tLim) break;
            let v1 = -1, v2 = -1, v3 = -1;
            let paintStr = '', mmuStr = '', p1Str = '', tPid = '';
            let i = tagAt + 9;
            while (i < gt) {
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              if (i >= gt || xml.charCodeAt(i) === 47) break;
              const ks = i;
              while (i < gt && xml.charCodeAt(i) > 32 && xml.charCodeAt(i) !== 61) i++;
              const ke = i;
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              if (i >= gt || xml.charCodeAt(i) !== 61) break;
              i++;
              while (i < gt && xml.charCodeAt(i) <= 32) i++;
              const q = xml.charCodeAt(i);
              if (q !== 34 && q !== 39) break;
              i++;
              const vs = i;
              while (i < gt && xml.charCodeAt(i) !== q) i++;
              const ve = i;
              if (i < gt) i++;
              const klen = ke - ks;
              if (klen === 2) {
                const c0 = xml.charCodeAt(ks) | 32, c1 = xml.charCodeAt(ks + 1);
                if (c0 === 118) {
                  let val = 0;
                  for (let d = vs; d < ve; d++) val = val * 10 + (xml.charCodeAt(d) - 48);
                  if (c1 === 49) v1 = val;
                  else if (c1 === 50) v2 = val;
                  else if (c1 === 51) v3 = val;
                } else if (c0 === 112 && c1 === 49) {
                  p1Str = xml.slice(vs, ve);
                }
              } else if (klen === 3 && (xml.charCodeAt(ks) | 32) === 112 && (xml.charCodeAt(ks + 1) | 32) === 105 && (xml.charCodeAt(ks + 2) | 32) === 100) {
                tPid = xml.slice(vs, ve);
              } else if (klen === 11 && xml.startsWith('paint_color', ks)) {
                paintStr = xml.slice(vs, ve);
              } else if (klen > 15 && xml.slice(ks, ke).toLowerCase().endsWith('mmu_segmentation')) {
                mmuStr = xml.slice(vs, ve);
              }
            }
            if (v1 >= 0 && v2 >= 0 && v3 >= 0) {
              let hex = '';
              if (paintStr || mmuStr) {
                const slot = paintedSlot(paintStr || mmuStr);
                hex = slot ? filamentColor(slot) : '';
              }
              if (!hex && p1Str) {
                const list = tPid ? colorGroups.get(`${mPath}:${tPid}`) : defaultColList;
                hex = list?.[Number(p1Str)] || '';
              }
              if (tCount >= tCap) {
                tCap *= 2;
                const next = new Int32Array(tCap * 3);
                next.set(tris.subarray(0, tCount * 3));
                tris = next;
              }
              const o = tCount * 3;
              tris[o] = v1; tris[o + 1] = v2; tris[o + 2] = v3;
              if (hex) {
                paintedTris += 1;
                if (!triPaints) triPaints = new Array(tCount).fill('');
                triPaints.push(hex);
              } else if (triPaints) {
                triPaints.push('');
              }
              tCount++;
            }
            p = gt + 1;
          }
        }

        const comps = [];
        const cStart = xml.indexOf('<components', openEnd + 1);
        if (cStart >= 0 && cStart < close) {
          const cEnd = xml.indexOf('</components>', cStart);
          const cBody = xml.slice(cStart, cEnd >= 0 && cEnd < close ? cEnd : close);
          const cRe = /<component\b([^>]*)\/?>/gi;
          let cm;
          while ((cm = cRe.exec(cBody))) {
            const cid = attr(cm[1], 'objectid');
            const cpath = (attr(cm[1], 'p:path') || attr(cm[1], 'path') || mPath).replace(/^\/+/, '').toLowerCase();
            comps.push({ id: cid, key: `${cpath}:${cid}`, transform: parseMat34(attr(cm[1], 'transform')) });
          }
        }
        const colList = pid ? colorGroups.get(`${mPath}:${pid}`) : null;
        objects.set(`${mPath}:${id}`, { id, name: objName, color: colList?.[pindex] || '', verts: verts.subarray(0, vCount * 3), vCount, tris: tris.subarray(0, tCount * 3), tCount, triPaints, comps });
      }

      const bStart = xml.lastIndexOf('<build');
      if (bStart >= 0) {
        const bMatch = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(xml.slice(bStart));
        if (bMatch) {
          const iRe = /<item\b([^>]*)\/?>/gi;
          let im;
          while ((im = iRe.exec(bMatch[1]))) {
            const oid = attr(im[1], 'objectid');
            if (oid) buildItems.push({ key: `${mPath}:${oid}`, transform: parseMat34(attr(im[1], 'transform')) });
          }
        }
      }
    }

    const parts = [];
    const assemblyTree = [];
    let outCap = 1024, outTris = 0;
    let outPos = new Float32Array(outCap * 9);
    let outParts = new Int32Array(outCap);
    const triHex: string[] = [];

    const emitObject = (key, xform, fallbackName, depth = 0, owner = '', partId = '') => {
      if (depth > 8) return [];
      const obj = objects.get(key);
      if (!obj) return [];
      const localNodes = [];
      if (obj.tCount && obj.vCount) {
        const pIdx = parts.length;
        const objMeta = print?.objects?.[owner || obj.id];
        const meta = objMeta?.parts?.[partId || obj.id];
        const slot = meta?.extruder || objMeta?.extruder || 0;
        const color = obj.color || (slot ? filamentColor(slot) : '');
        const role = meta?.role || '';
        parts.push({ id: `3mf-${pIdx + 1}`, name: meta?.name || (/^Object \d+$/.test(obj.name) && objMeta?.name) || obj.name || fallbackName || `Part ${pIdx + 1}`, color, protoKey: `3mf:${key}`,
          ...(role ? { role, hidden: true } : {}), ...(slot ? { filament: slot } : {}), ...(objMeta?.plate ? { plate: objMeta.plate } : {}) });
        const need = outTris + obj.tCount;
        if (need > outCap) {
          while (outCap < need) outCap *= 2;
          const nextPos = new Float32Array(outCap * 9);
          nextPos.set(outPos.subarray(0, outTris * 9));
          outPos = nextPos;
          const nextParts = new Int32Array(outCap);
          nextParts.set(outParts.subarray(0, outTris));
          outParts = nextParts;
        }
        const vs = obj.verts, ts = obj.tris, vc = obj.vCount, tc = obj.tCount, tp = obj.triPaints;
        if (xform) {
          const m0 = xform[0], m1 = xform[1], m2 = xform[2], m3 = xform[3], m4 = xform[4], m5 = xform[5], m6 = xform[6], m7 = xform[7], m8 = xform[8], m9 = xform[9], m10 = xform[10], m11 = xform[11];
          for (let t = 0; t < tc; t++) {
            const i0 = ts[t * 3], i1 = ts[t * 3 + 1], i2 = ts[t * 3 + 2];
            if (i0 >= vc || i1 >= vc || i2 >= vc) continue;
            const a = i0 * 3, b = i1 * 3, c = i2 * 3, o = outTris * 9;
            const ax = vs[a], ay = vs[a + 1], az = vs[a + 2];
            const bx = vs[b], by = vs[b + 1], bz = vs[b + 2];
            const cx = vs[c], cy = vs[c + 1], cz = vs[c + 2];
            outPos[o] = ax * m0 + ay * m3 + az * m6 + m9; outPos[o + 1] = ax * m1 + ay * m4 + az * m7 + m10; outPos[o + 2] = ax * m2 + ay * m5 + az * m8 + m11;
            outPos[o + 3] = bx * m0 + by * m3 + bz * m6 + m9; outPos[o + 4] = bx * m1 + by * m4 + bz * m7 + m10; outPos[o + 5] = bx * m2 + by * m5 + bz * m8 + m11;
            outPos[o + 6] = cx * m0 + cy * m3 + cz * m6 + m9; outPos[o + 7] = cx * m1 + cy * m4 + cz * m7 + m10; outPos[o + 8] = cx * m2 + cy * m5 + cz * m8 + m11;
            outParts[outTris++] = pIdx;
            if (paintedTris) triHex.push((tp && tp[t]) || color);
          }
        } else {
          for (let t = 0; t < tc; t++) {
            const i0 = ts[t * 3], i1 = ts[t * 3 + 1], i2 = ts[t * 3 + 2];
            if (i0 >= vc || i1 >= vc || i2 >= vc) continue;
            const a = i0 * 3, b = i1 * 3, c = i2 * 3, o = outTris * 9;
            outPos[o] = vs[a]; outPos[o + 1] = vs[a + 1]; outPos[o + 2] = vs[a + 2];
            outPos[o + 3] = vs[b]; outPos[o + 4] = vs[b + 1]; outPos[o + 5] = vs[b + 2];
            outPos[o + 6] = vs[c]; outPos[o + 7] = vs[c + 1]; outPos[o + 8] = vs[c + 2];
            outParts[outTris++] = pIdx;
            if (paintedTris) triHex.push((tp && tp[t]) || color);
          }
        }
        localNodes.push({ kind: 'part', part: pIdx });
      }
      const childNodes = [];
      for (const comp of obj.comps) {
        const combined = comp.transform && xform
          ? (() => {
            const m = comp.transform, n = xform;
            return [
              m[0] * n[0] + m[1] * n[3] + m[2] * n[6], m[0] * n[1] + m[1] * n[4] + m[2] * n[7], m[0] * n[2] + m[1] * n[5] + m[2] * n[8],
              m[3] * n[0] + m[4] * n[3] + m[5] * n[6], m[3] * n[1] + m[4] * n[4] + m[5] * n[7], m[3] * n[2] + m[4] * n[5] + m[5] * n[8],
              m[6] * n[0] + m[7] * n[3] + m[8] * n[6], m[6] * n[1] + m[7] * n[4] + m[8] * n[7], m[6] * n[2] + m[7] * n[5] + m[8] * n[8],
              m[9] * n[0] + m[10] * n[3] + m[11] * n[6] + n[9], m[9] * n[1] + m[10] * n[4] + m[11] * n[7] + n[10], m[9] * n[2] + m[10] * n[5] + m[11] * n[8] + n[11],
            ];
          })()
          : (comp.transform || xform);
        childNodes.push(...emitObject(comp.key, combined, obj.name, depth + 1, owner || obj.id, comp.id));
      }
      if (childNodes.length) {
        const all = [...localNodes, ...childNodes];
        if (all.length === 1 && all[0].kind === 'part') return all;
        return [{ kind: 'assembly', name: obj.name || fallbackName || `Assembly ${obj.id}`, children: all }];
      }
      return localNodes;
    };

    if (buildItems.length) {
      for (const item of buildItems) assemblyTree.push(...emitObject(item.key, item.transform, name.replace(/\.[^.]+$/, '')));
    } else {
      for (const key of objects.keys()) assemblyTree.push(...emitObject(key, null, name.replace(/\.[^.]+$/, '')));
    }

    const sourceProgram = detectSourceProgram(mfHints, { name, format: '3MF' });
    let vertexColors = null;
    if (paintedTris) {
      vertexColors = new Uint8Array(triHex.length * 12).fill(255);
      for (let t = 0; t < triHex.length; t++) {
        const v = parseInt((triHex[t] || '#cfd5de').slice(1), 16);
        const r = v >> 16, g = (v >> 8) & 255, b = v & 255, o = t * 12;
        vertexColors[o] = r; vertexColors[o + 1] = g; vertexColors[o + 2] = b;
        vertexColors[o + 4] = r; vertexColors[o + 5] = g; vertexColors[o + 6] = b;
        vertexColors[o + 8] = r; vertexColors[o + 9] = g; vertexColors[o + 10] = b;
      }
    }
    if (print) print.paintedTriangles = paintedTris;
    const positions = outPos.subarray(0, outTris * 9).slice();
    const triParts = outParts.subarray(0, outTris).slice();
    return finalizeScene({ mode: '3d', format: '3MF', unit, parts, positions, triParts, assemblyTree, sourceProgram, surface: { vertexColors, print } });
  }

  // Slicer painting stores a triangle as a quadtree of nibbles, written back to front. Low two bits: split
  // sides; high two bits: filament, with 3 meaning "read 3 + next nibble". Returns the slot covering most area.
  function paintedSlot(code) {
    const s = String(code || '');
    let at = s.length - 1;
    if (at < 0) return 0;
    MF_PAINT_SHARE.fill(0);
    let maxSlot = 0;
    const nibble = () => {
      if (at < 0) return 0;
      const c = s.charCodeAt(at--);
      if (c >= 48 && c <= 57) return c - 48;
      if (c >= 97 && c <= 102) return c - 87;
      if (c >= 65 && c <= 70) return c - 55;
      return 0;
    };
    const walk = (area: number, depth: number) => {
      const n = nibble(), split = n & 3;
      if (split && depth < 12) { const sub = area / (split + 1); for (let i = 0; i <= split; i++) walk(sub, depth + 1); return; }
      let slot = n >> 2;
      if (slot === 3) slot = 3 + nibble();
      if (slot < 24) {
        MF_PAINT_SHARE[slot] += area;
        if (slot > maxSlot) maxSlot = slot;
      }
    };
    walk(1, 0);
    let best = 0, bestArea = -1;
    for (let i = 0; i <= maxSlot; i++) {
      if (MF_PAINT_SHARE[i] > bestArea) { bestArea = MF_PAINT_SHARE[i]; best = i; }
    }
    return best;
  }

  /** Plates, filaments, bed and per-part roles from Bambu/Orca (JSON + XML) or PrusaSlicer (INI + XML) metadata. */
  function readPrintSettings(readFile) {
    const orca = readFile('metadata/project_settings.config'), model = readFile('metadata/model_settings.config');
    const prusa = readFile('metadata/slic3r_pe.config'), prusaModel = readFile('metadata/slic3r_pe_model.config');
    if (!orca && !model && !prusa && !prusaModel) return null;
    const out: Record<string, any> = { filaments: [], plates: [], objects: {} };
    const list = (v) => (Array.isArray(v) ? v : v == null ? [] : String(v).split(';')).map((x) => String(x).trim());
    const bedSize = (points) => {
      const xy = points.map((p) => p.split('x').map(Number)).filter((p) => p.length === 2 && p.every(Number.isFinite));
      if (xy.length < 3) return null;
      const xs = xy.map((p) => p[0]), ys = xy.map((p) => p[1]);
      return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
    };
    let cfg: Record<string, any> = {};
    try { if (orca) cfg = JSON.parse(orca); } catch { /* a broken settings file only loses the metadata */ }
    if (prusa) for (const line of prusa.split(/\r?\n/)) { const m = /^;?\s*([a-z0-9_]+)\s*=\s*(.*)$/i.exec(line); if (m) cfg[m[1]] = m[2]; }
    const colors = list(cfg.filament_colour || cfg.extruder_colour), types = list(cfg.filament_type);
    out.filaments = colors.map((c, i) => ({ color: /^#[0-9a-f]{6}/i.test(c) ? c.slice(0, 7).toLowerCase() : '', type: types[i] || types[0] || '' }));
    const num = (v) => { const n = parseFloat(Array.isArray(v) ? v[0] : v); return Number.isFinite(n) ? n : 0; };
    out.layerHeight = num(cfg.layer_height);
    out.nozzle = num(cfg.nozzle_diameter);
    out.infill = String(cfg.sparse_infill_density || cfg.fill_density || '');
    out.supports = ['1', 'true'].includes(String(cfg.enable_support ?? cfg.support_material ?? ''));
    out.printer = String(cfg.printer_model || cfg.printer_settings_id || '');
    out.bed = bedSize(Array.isArray(cfg.printable_area) ? cfg.printable_area.map(String) : String(cfg.bed_shape || cfg.printable_area || '').split(','));
    const tagValue = (src, key) => {
      const m = new RegExp(`<metadata\\b[^>]*\\bkey\\s*=\\s*"${key}"[^>]*\\bvalue\\s*=\\s*"([^"]*)"`, 'i').exec(src);
      return m ? m[1] : '';
    };
    const roles = { modifier_part: 'modifier', parametermodifier: 'modifier', negative_part: 'negative volume', negativevolume: 'negative volume', support_blocker: 'support blocker', supportblocker: 'support blocker', support_enforcer: 'support enforcer', supportenforcer: 'support enforcer' };
    for (const m of (model || prusaModel).matchAll(/<object\b[^>]*\bid\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/object>/gi)) {
      const own = m[2].replace(/<part\b[\s\S]*?<\/part>|<volume\b[\s\S]*?<\/volume>/gi, '');
      const entry = { name: tagValue(own, 'name'), extruder: Number(tagValue(own, 'extruder')) || 0, parts: {}, plate: 0 };
      for (const p of m[2].matchAll(/<part\b([^>]*)>([\s\S]*?)<\/part>/gi)) {
        const id = /\bid\s*=\s*"([^"]+)"/i.exec(p[1])?.[1];
        const subtype = /\bsubtype\s*=\s*"([^"]+)"/i.exec(p[1])?.[1] || '';
        if (id) entry.parts[id] = { name: tagValue(p[2], 'name'), extruder: Number(tagValue(p[2], 'extruder')) || 0, role: roles[subtype.toLowerCase()] || '' };
      }
      out.objects[m[1]] = entry;
    }
    for (const m of model.matchAll(/<plate>([\s\S]*?)<\/plate>/gi)) {
      const id = Number(tagValue(m[1], 'plater_id')) || out.plates.length + 1;
      const objects = [...m[1].matchAll(/<metadata\b[^>]*\bkey\s*=\s*"object_id"[^>]*\bvalue\s*=\s*"([^"]+)"/gi)].map((o) => o[1]);
      out.plates.push({ id, name: tagValue(m[1], 'plater_name'), objects: objects.length });
      for (const o of objects) if (out.objects[o]) out.objects[o].plate = id;
    }
    return out;
  }

  function parsePLY(input, name = 'model.ply') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    const dec = new TextDecoder();
    const headChunk = dec.decode(bytes.subarray(0, Math.min(8192, bytes.length)));
    const endMatch = /end_header\r?\n/.exec(headChunk);
    if (!endMatch) throw new Error('Invalid PLY header');
    const headerText = headChunk.slice(0, endMatch.index);
    const bodyByteOffset = new TextEncoder().encode(headChunk.slice(0, endMatch.index + endMatch[0].length)).length;

    let format = 'ascii';
    const elements = [];
    const plyHints = [];
    let curEl = null;
    for (const raw of headerText.split(/\r?\n/)) {
      const trimmed = raw.trim();
      if (/^comment\s+/i.test(trimmed)) {
        plyHints.push(trimmed.slice(8).trim());
        continue;
      }
      const t = trimmed.split(/\s+/);
      if (t[0] === 'format') format = t[1] || 'ascii';
      else if (t[0] === 'element') {
        curEl = { name: t[1], count: parseInt(t[2], 10) || 0, props: [] };
        elements.push(curEl);
      } else if (t[0] === 'property' && curEl) {
        if (t[1] === 'list') curEl.props.push({ list: true, countType: t[2], itemType: t[3], name: t[4] });
        else curEl.props.push({ list: false, type: t[1], name: t[2] });
      }
    }

    const triList = [];
    const parts = [{ id: 'ply-1', name: name.replace(/\.[^.]+$/, '') || 'Mesh', color: partColor(0) }];
    const sourceProgram = detectSourceProgram(plyHints, { name, format: 'PLY' });
    const vertexEl = elements.find((el) => el.name === 'vertex');
    const props = new Map<string, number>((vertexEl?.props || []).map((p, i) => [p.name, i] as [string, number]));
    const packed = elements.find((el) => el.name === 'chunk') && props.has('packed_position');
    // Float64 so packed 32-bit integers survive; only the columns the viewer reads are kept.
    const wanted = ['x', 'y', 'z', 'nx', 'ny', 'nz', 'red', 'green', 'blue', 'alpha', 'diffuse_red', 'diffuse_green', 'diffuse_blue',
      'r', 'g', 'b', 'intensity', 'scalar_Intensity', 'scalar_intensity', 's', 't', 'u', 'v', 'texture_u', 'texture_v', 'opacity', 'f_dc_0', 'f_dc_1', 'f_dc_2',
      'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3',
      'packed_position', 'packed_rotation', 'packed_scale', 'packed_color'].filter((key) => props.has(key));
    const columns: Record<string, Float32Array | Float64Array> = {};
    const chunkRows = [];
    const available = vertexEl?.count || 0;
    if (available > bytes.length) throw new Error('Invalid PLY vertex count');
    for (const key of wanted) columns[key] = key.startsWith('packed_') ? new Float64Array(available) : new Float32Array(available);
    const faces = [];
    if (format === 'ascii') {
      const text = dec.decode(bytes.subarray(bodyByteOffset));
      let at = 0;
      const nextLine = () => {
        while (at < text.length) {
          let end = text.indexOf('\n', at);
          if (end < 0) end = text.length;
          const line = text.slice(at, end).trim();
          at = end + 1;
          if (line) return line;
        }
        return null;
      };
      for (const el of elements) {
        for (let i = 0; i < el.count; i++) {
          const line = nextLine();
          if (line == null) break;
          if (el.name === 'vertex') {
            const vals = line.split(/\s+/);
            for (const key of wanted) columns[key][i] = Number(vals[props.get(key)]) || 0;
          } else if (el.name === 'face') {
            const vals = line.split(/\s+/).map(Number);
            faces.push(vals.slice(1, 1 + (vals[0] | 0)));
          }
        }
      }
    } else {
      const le = format !== 'binary_big_endian';
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const sizes = { char: 1, int8: 1, uchar: 1, uint8: 1, short: 2, int16: 2, ushort: 2, uint16: 2, int: 4, int32: 4, uint: 4, uint32: 4, float: 4, float32: 4, double: 8, float64: 8 };
      let off = bodyByteOffset;
      const readAt = (type, at) => {
        if (type === 'float' || type === 'float32') return dv.getFloat32(at, le);
        if (type === 'uchar' || type === 'uint8') return dv.getUint8(at);
        if (type === 'int' || type === 'int32') return dv.getInt32(at, le);
        if (type === 'uint' || type === 'uint32') return dv.getUint32(at, le);
        if (type === 'double' || type === 'float64') return dv.getFloat64(at, le);
        if (type === 'char' || type === 'int8') return dv.getInt8(at);
        if (type === 'short' || type === 'int16') return dv.getInt16(at, le);
        if (type === 'ushort' || type === 'uint16') return dv.getUint16(at, le);
        return dv.getFloat32(at, le);
      };
      const readVal = (type) => { const v = readAt(type, off); off += sizes[type] || 4; return v; };
      for (const el of elements) {
        const fixed = !el.props.some((p) => p.list);
        if (fixed) {
          const offsets = [];
          let stride = 0;
          for (const p of el.props) { offsets.push(stride); stride += sizes[p.type] || 4; }
          const rows = stride ? Math.min(el.count, Math.floor((bytes.length - off) / stride)) : 0;
          if (el.name === 'vertex') {
            for (const key of wanted) {
              const idx = props.get(key), type = el.props[idx].type, out = columns[key], colOff = offsets[idx];
              if (type === 'float' || type === 'float32') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getFloat32(at, le);
              } else if (type === 'uchar' || type === 'uint8') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = bytes[at];
              } else if (type === 'int' || type === 'int32') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getInt32(at, le);
              } else if (type === 'uint' || type === 'uint32') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getUint32(at, le);
              } else if (type === 'double' || type === 'float64') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getFloat64(at, le);
              } else if (type === 'short' || type === 'int16') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getInt16(at, le);
              } else if (type === 'ushort' || type === 'uint16') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getUint16(at, le);
              } else if (type === 'char' || type === 'int8') {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getInt8(at);
              } else {
                for (let i = 0, at = off + colOff; i < rows; i++, at += stride) out[i] = dv.getFloat32(at, le);
              }
            }
          } else if (el.name === 'chunk') {
            for (let i = 0; i < rows; i++) {
              const row = {};
              el.props.forEach((p, k) => { row[p.name] = readAt(p.type, off + i * stride + offsets[k]); });
              chunkRows.push(row);
            }
          }
          off += rows * stride;
          continue;
        }
        for (let i = 0; i < el.count && off < bytes.length; i++) {
          let indices = null;
          el.props.forEach((p) => {
            if (!p.list) {
              const v = readVal(p.type);
              if (el.name === 'vertex' && columns[p.name]) columns[p.name][i] = v;
              return;
            }
            const cnt = readVal(p.countType);
            if (el.name === 'face' && (p.name === 'vertex_indices' || p.name === 'vertex_index' || !indices)) {
              indices = [];
              for (let k = 0; k < cnt; k++) indices.push(readVal(p.itemType));
            } else off += cnt * (sizes[p.itemType] || 4);
          });
          if (el.name === 'face' && indices?.length >= 3) faces.push(indices);
        }
      }
    }

    const cloudName = parts[0].name;
    if (packed) return cloudScene('PLY', cloudName, unpackCompressedSplats(columns, chunkRows, available), sourceProgram);
    if (columns.f_dc_0 && columns.scale_0 && columns.rot_0) return cloudScene('PLY', cloudName, splatsFromPlyColumns(columns, available), sourceProgram);

    const { x, y, z } = columns;
    if (!x || !y || !z) throw new Error('PLY has no vertex positions');
    const red = columns.red || columns.diffuse_red || columns.r, green = columns.green || columns.diffuse_green || columns.g, blue = columns.blue || columns.diffuse_blue || columns.b;
    const colorType = red ? vertexEl.props[props.get(columns.red ? 'red' : columns.diffuse_red ? 'diffuse_red' : 'r')].type : '';
    const colorGain = /^(?:float|double)/.test(colorType) ? 255 : /16|^ushort$|^short$/.test(colorType) ? 1 / 257 : 1;
    if (!faces.length) {
      const colors = new Uint8Array(available * 4).fill(255);
      const intensity = columns.intensity || columns.scalar_Intensity || columns.scalar_intensity;
      if (red && green && blue) {
        for (let i = 0; i < available; i++) { colors[i * 4] = red[i] * colorGain; colors[i * 4 + 1] = green[i] * colorGain; colors[i * 4 + 2] = blue[i] * colorGain; }
      } else if (intensity) {
        let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < available; i++) { if (intensity[i] < lo) lo = intensity[i]; if (intensity[i] > hi) hi = intensity[i]; }
        for (let i = 0; i < available; i++) colors.fill(Math.round(30 + 225 * ((intensity[i] - lo) / Math.max(1e-9, hi - lo))), i * 4, i * 4 + 3);
      } else for (let i = 0; i < available; i++) { colors[i * 4] = 150; colors[i * 4 + 1] = 178; colors[i * 4 + 2] = 205; }
      const positions = new Float32Array(available * 3);
      for (let i = 0; i < available; i++) { positions[i * 3] = x[i]; positions[i * 3 + 1] = y[i]; positions[i * 3 + 2] = z[i]; }
      return cloudScene('PLY', cloudName, { kind: 'points', count: available, positions, colors }, sourceProgram);
    }

    const { nx, ny, nz } = columns;
    const us = columns.s || columns.u || columns.texture_u, vs = columns.t || columns.v || columns.texture_v;
    const vertexNormals = nx && ny && nz ? [] : null, vertexColors = red && green && blue ? [] : null, uvs = us && vs ? [] : null;
    let hasQuad = false;
    const wireEdges = [];
    for (const face of faces) {
      const valid = face.every((i) => i >= 0 && i < available);
      if (!valid) continue;
      for (let k = 1; k + 1 < face.length; k++) {
        for (const i of [face[0], face[k], face[k + 1]]) {
          triList.push(x[i], y[i], z[i]);
          vertexNormals?.push(nx[i], ny[i], nz[i]);
          vertexColors?.push(red[i] * colorGain, green[i] * colorGain, blue[i] * colorGain, 255);
          uvs?.push(us[i], 1 - vs[i]);
        }
        triList.push(0);
      }
      if (face.length > 3) hasQuad = true;
      for (let k = 0; k < face.length; k++) {
        const i = face[k], j = face[(k + 1) % face.length];
        if (i < j) wireEdges.push(x[i], y[i], z[i], x[j], y[j], z[j]);
      }
    }
    return finalizeScene({ mode: '3d', format: 'PLY', parts, triList, sourceProgram, surface: {
      ...(vertexNormals ? { vertexNormals: Float32Array.from(vertexNormals) } : {}),
      ...(vertexColors ? { vertexColors: Uint8Array.from(vertexColors) } : {}),
      ...(uvs ? { uvs: Float32Array.from(uvs) } : {}),
      ...(hasQuad ? { wireEdges: Float32Array.from(wireEdges) } : {}),
    } });
  }

  // ---------- Point clouds + Gaussian splats ----------
  const SH_C0 = 0.28209479177387814;
  const byte = (v) => Math.max(0, Math.min(255, Math.round(v)));

  /** Same cloud, shuffled, so drawing the first N points is an even subsample (the viewer's point budget). */
  function shuffleCloud(cloud) {
    const { count, positions, colors } = cloud;
    let seed = 0x2f6e2b1;
    for (let i = count - 1; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = Math.floor((seed / 4294967296) * (i + 1));
      for (let c = 0; c < 3; c++) { const t = positions[i * 3 + c]; positions[i * 3 + c] = positions[j * 3 + c]; positions[j * 3 + c] = t; }
      for (let c = 0; c < 4; c++) { const t = colors[i * 4 + c]; colors[i * 4 + c] = colors[j * 4 + c]; colors[j * 4 + c] = t; }
    }
    return cloud;
  }

  function cloudScene(format, name, cloud, sourceProgram = null) {
    if (!cloud.count) throw new Error('No points in this file.');
    if (cloud.kind === 'points') shuffleCloud(cloud);
    return finalizeScene({ mode: '3d', format, unit: 'units', parts: [{ id: 'cloud-1', name, color: partColor(0) }], triList: [], sourceProgram, surface: { cloud } });
  }

  // Splat frames are Y-down (training cameras) or Y-up (SPZ, glTF); both become the viewer's Z-up.
  // Rotations are stored w,x,y,z.
  function turnSplats(cloud, yDown) {
    const { positions, rotations, count } = cloud;
    const h = Math.SQRT1_2 * (yDown ? -1 : 1);
    for (let i = 0; i < count; i++) {
      const y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      positions[i * 3 + 1] = yDown ? z : -z;
      positions[i * 3 + 2] = yDown ? -y : y;
      const o = i * 4;
      const qw = rotations[o], qx = rotations[o + 1], qy = rotations[o + 2], qz = rotations[o + 3];
      rotations[o] = Math.SQRT1_2 * qw - h * qx;
      rotations[o + 1] = Math.SQRT1_2 * qx + h * qw;
      rotations[o + 2] = Math.SQRT1_2 * qy - h * qz;
      rotations[o + 3] = Math.SQRT1_2 * qz + h * qy;
    }
    return cloud;
  }

  function emptySplats(count) {
    return { kind: 'splat', count, positions: new Float32Array(count * 3), colors: new Uint8Array(count * 4), scales: new Float32Array(count * 3), rotations: new Float32Array(count * 4) };
  }

  function splatsFromPlyColumns(col, count) {
    const out = emptySplats(count);
    const px = col.x, py = col.y, pz = col.z;
    const s0 = col.scale_0, s1 = col.scale_1, s2 = col.scale_2;
    const r0 = col.rot_0, r1 = col.rot_1, r2 = col.rot_2, r3 = col.rot_3;
    const f0 = col.f_dc_0, f1 = col.f_dc_1, f2 = col.f_dc_2, op = col.opacity;
    const outPos = out.positions, outSc = out.scales, outRot = out.rotations, outCol = out.colors;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3, i4 = i * 4;
      outPos[i3] = px[i]; outPos[i3 + 1] = py[i]; outPos[i3 + 2] = pz[i];
      outSc[i3] = Math.exp(s0[i]); outSc[i3 + 1] = Math.exp(s1[i]); outSc[i3 + 2] = Math.exp(s2[i]);
      const q0 = r0[i], q1 = r1[i], q2 = r2[i], q3 = r3[i];
      const invLen = 1 / (Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3) || 1);
      outRot[i4] = q0 * invLen; outRot[i4 + 1] = q1 * invLen; outRot[i4 + 2] = q2 * invLen; outRot[i4 + 3] = q3 * invLen;
      const alpha = op ? 1 / (1 + Math.exp(-op[i])) : 1;
      outCol[i4] = byte((0.5 + SH_C0 * f0[i]) * 255);
      outCol[i4 + 1] = byte((0.5 + SH_C0 * f1[i]) * 255);
      outCol[i4 + 2] = byte((0.5 + SH_C0 * f2[i]) * 255);
      outCol[i4 + 3] = byte(alpha * 255);
    }
    return turnSplats(out, true);
  }

  /** SuperSplat / PlayCanvas "compressed.ply": 256-splat chunks with quantised 32-bit fields. */
  function unpackCompressedSplats(col, chunks, count) {
    const out = emptySplats(count);
    const outPos = out.positions, outSc = out.scales, outRot = out.rotations, outCol = out.colors;
    const pArr = col.packed_position, sArr = col.packed_scale, rArr = col.packed_rotation, kArr = col.packed_color;
    const inv11 = 1 / 2047, inv10 = 1 / 1023, inv8 = 1 / 255, norm = Math.SQRT2;
    let lastChunk = -1;
    let minX = 0, spanX = 0, minY = 0, spanY = 0, minZ = 0, spanZ = 0;
    let minSX = 0, spanSX = 0, minSY = 0, spanSY = 0, minSZ = 0, spanSZ = 0;
    let hasR = false, minR = 0, spanR = 0, hasG = false, minG = 0, spanG = 0, hasB = false, minB = 0, spanB = 0;
    for (let i = 0; i < count; i++) {
      const ci = i >> 8;
      if (ci !== lastChunk) {
        const c = chunks[ci];
        if (!c) throw new Error('Compressed PLY is missing chunk data');
        lastChunk = ci;
        minX = c.min_x; spanX = c.max_x - minX;
        minY = c.min_y; spanY = c.max_y - minY;
        minZ = c.min_z; spanZ = c.max_z - minZ;
        minSX = c.min_scale_x; spanSX = c.max_scale_x - minSX;
        minSY = c.min_scale_y; spanSY = c.max_scale_y - minSY;
        minSZ = c.min_scale_z; spanSZ = c.max_scale_z - minSZ;
        hasR = Number.isFinite(c.min_r) && Number.isFinite(c.max_r); minR = c.min_r; spanR = c.max_r - minR;
        hasG = Number.isFinite(c.min_g) && Number.isFinite(c.max_g); minG = c.min_g; spanG = c.max_g - minG;
        hasB = Number.isFinite(c.min_b) && Number.isFinite(c.max_b); minB = c.min_b; spanB = c.max_b - minB;
      }
      const p = pArr[i], s = sArr[i], r = rArr[i], k = kArr[i];
      const i3 = i * 3, i4 = i * 4;
      outPos[i3] = minX + spanX * (((p >>> 21) & 2047) * inv11);
      outPos[i3 + 1] = minY + spanY * (((p >>> 11) & 1023) * inv10);
      outPos[i3 + 2] = minZ + spanZ * ((p & 2047) * inv11);
      outSc[i3] = Math.exp(minSX + spanSX * (((s >>> 21) & 2047) * inv11));
      outSc[i3 + 1] = Math.exp(minSY + spanSY * (((s >>> 11) & 1023) * inv10));
      outSc[i3 + 2] = Math.exp(minSZ + spanSZ * ((s & 2047) * inv11));
      const v0 = (((r >>> 20) & 1023) * inv10 - 0.5) * norm;
      const v1 = (((r >>> 10) & 1023) * inv10 - 0.5) * norm;
      const v2 = ((r & 1023) * inv10 - 0.5) * norm;
      const largest = (r >>> 30) & 3;
      const v3 = Math.sqrt(Math.max(0, 1 - (v0 * v0 + v1 * v1 + v2 * v2)));
      if (largest === 0) { outRot[i4] = v3; outRot[i4 + 1] = v0; outRot[i4 + 2] = v1; outRot[i4 + 3] = v2; }
      else if (largest === 1) { outRot[i4] = v0; outRot[i4 + 1] = v3; outRot[i4 + 2] = v1; outRot[i4 + 3] = v2; }
      else if (largest === 2) { outRot[i4] = v0; outRot[i4 + 1] = v1; outRot[i4 + 2] = v3; outRot[i4 + 3] = v2; }
      else { outRot[i4] = v0; outRot[i4 + 1] = v1; outRot[i4 + 2] = v2; outRot[i4 + 3] = v3; }
      const cr = ((k >>> 24) & 255) * inv8, cg = ((k >>> 16) & 255) * inv8, cb = ((k >>> 8) & 255) * inv8;
      outCol[i4] = byte((hasR ? minR + spanR * cr : cr) * 255);
      outCol[i4 + 1] = byte((hasG ? minG + spanG * cg : cg) * 255);
      outCol[i4 + 2] = byte((hasB ? minB + spanB * cb : cb) * 255);
      outCol[i4 + 3] = k & 255;
    }
    return turnSplats(out, true);
  }

  /** antimatter15 .splat: 32 bytes each = position f32x3, linear scale f32x3, RGBA u8x4, rotation u8x4 (w,x,y,z). */
  function parseSplat(input, name = 'scene.splat') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    if (!bytes.length || bytes.length % 32) throw new Error('Invalid .splat file');
    const count = bytes.length / 32;
    const out = emptySplats(count);
    const outPos = out.positions, outSc = out.scales, outRot = out.rotations, outCol = out.colors;
    const aligned = (bytes.byteOffset & 3) === 0;
    const f32 = aligned ? new Float32Array(bytes.buffer, bytes.byteOffset, count * 8) : null;
    const dv = aligned ? null : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let i = 0; i < count; i++) {
      const i3 = i * 3, i4 = i * 4, o = i * 32;
      if (f32) {
        const f8 = i * 8;
        outPos[i3] = f32[f8]; outPos[i3 + 1] = f32[f8 + 1]; outPos[i3 + 2] = f32[f8 + 2];
        outSc[i3] = f32[f8 + 3]; outSc[i3 + 1] = f32[f8 + 4]; outSc[i3 + 2] = f32[f8 + 5];
      } else {
        outPos[i3] = dv.getFloat32(o, true); outPos[i3 + 1] = dv.getFloat32(o + 4, true); outPos[i3 + 2] = dv.getFloat32(o + 8, true);
        outSc[i3] = dv.getFloat32(o + 12, true); outSc[i3 + 1] = dv.getFloat32(o + 16, true); outSc[i3 + 2] = dv.getFloat32(o + 20, true);
      }
      outCol[i4] = bytes[o + 24]; outCol[i4 + 1] = bytes[o + 25]; outCol[i4 + 2] = bytes[o + 26]; outCol[i4 + 3] = bytes[o + 27];
      const q0 = (bytes[o + 28] - 128) * (1 / 128), q1 = (bytes[o + 29] - 128) * (1 / 128);
      const q2 = (bytes[o + 30] - 128) * (1 / 128), q3 = (bytes[o + 31] - 128) * (1 / 128);
      const invLen = 1 / (Math.sqrt(q0 * q0 + q1 * q1 + q2 * q2 + q3 * q3) || 1);
      outRot[i4] = q0 * invLen; outRot[i4 + 1] = q1 * invLen; outRot[i4 + 2] = q2 * invLen; outRot[i4 + 3] = q3 * invLen;
    }
    return cloudScene('SPLAT', name.replace(/\.[^.]+$/, '') || 'Splat', turnSplats(out, true));
  }

  /** Niantic SPZ versions 1-3 (gzip). Version 4 uses ZSTD, which the webview cannot decode. */
  function parseSPZ(input, name = 'scene.spz') {
    let bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    if (bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = gunzip(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.length < 16 || dv.getUint32(0, true) !== 0x5053474e) throw new Error('Invalid SPZ file');
    const version = dv.getUint32(4, true), count = dv.getUint32(8, true), fraction = 1 / (1 << bytes[13]);
    if (version > 3) throw new Error(`SPZ version ${version} is not supported yet. Export it as SPZ 3 or PLY.`);
    if (version < 2) throw new Error('SPZ version 1 is not supported. Export it as SPZ 3 or PLY.');
    const rotSize = version >= 3 ? 4 : 3;
    if (bytes.length < 16 + count * (9 + 1 + 3 + 3 + rotSize)) throw new Error('SPZ file is truncated');
    const out = emptySplats(count);
    const outPos = out.positions, outSc = out.scales, outRot = out.rotations, outCol = out.colors;
    const alphaAt = 16 + count * 9, colorAt = alphaAt + count, scaleAt = colorAt + count * 3, rotAt = scaleAt + count * 3;
    const inv511 = Math.SQRT1_2 / 511;
    const colorMul = SH_C0 / 0.15;
    const colorBias = (0.5 - SH_C0 * (0.5 / 0.15)) * 255;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3, i4 = i * 4, p0 = 16 + i * 9;
      outPos[i3] = (((bytes[p0] | (bytes[p0 + 1] << 8) | (bytes[p0 + 2] << 16)) << 8) >> 8) * fraction;
      outPos[i3 + 1] = (((bytes[p0 + 3] | (bytes[p0 + 4] << 8) | (bytes[p0 + 5] << 16)) << 8) >> 8) * fraction;
      outPos[i3 + 2] = (((bytes[p0 + 6] | (bytes[p0 + 7] << 8) | (bytes[p0 + 8] << 16)) << 8) >> 8) * fraction;
      const ca = colorAt + i3, sa = scaleAt + i3;
      outCol[i4] = byte(colorBias + bytes[ca] * colorMul);
      outCol[i4 + 1] = byte(colorBias + bytes[ca + 1] * colorMul);
      outCol[i4 + 2] = byte(colorBias + bytes[ca + 2] * colorMul);
      outCol[i4 + 3] = bytes[alphaAt + i];
      outSc[i3] = Math.exp(bytes[sa] * 0.0625 - 10);
      outSc[i3 + 1] = Math.exp(bytes[sa + 1] * 0.0625 - 10);
      outSc[i3 + 2] = Math.exp(bytes[sa + 2] * 0.0625 - 10);
      const r = rotAt + i * rotSize;
      if (version >= 3) {
        const packedQuat = dv.getUint32(r, true);
        const largest = packedQuat >>> 30;
        const f2 = packedQuat & 1023, f1 = (packedQuat >>> 10) & 1023, f0 = (packedQuat >>> 20) & 1023;
        const v0 = (f0 & 512 ? -1 : 1) * (f0 & 511) * inv511;
        const v1 = (f1 & 512 ? -1 : 1) * (f1 & 511) * inv511;
        const v2 = (f2 & 512 ? -1 : 1) * (f2 & 511) * inv511;
        const v3 = Math.sqrt(Math.max(0, 1 - (v0 * v0 + v1 * v1 + v2 * v2)));
        // q is x,y,z,w -> store w,x,y,z
        if (largest === 0) { outRot[i4] = v2; outRot[i4 + 1] = v3; outRot[i4 + 2] = v0; outRot[i4 + 3] = v1; }
        else if (largest === 1) { outRot[i4] = v2; outRot[i4 + 1] = v0; outRot[i4 + 2] = v3; outRot[i4 + 3] = v1; }
        else if (largest === 2) { outRot[i4] = v2; outRot[i4 + 1] = v0; outRot[i4 + 2] = v1; outRot[i4 + 3] = v3; }
        else { outRot[i4] = v3; outRot[i4 + 1] = v0; outRot[i4 + 2] = v1; outRot[i4 + 3] = v2; }
      } else {
        const q0 = bytes[r] / 127.5 - 1, q1 = bytes[r + 1] / 127.5 - 1, q2 = bytes[r + 2] / 127.5 - 1;
        outRot[i4] = Math.sqrt(Math.max(0, 1 - q0 * q0 - q1 * q1 - q2 * q2));
        outRot[i4 + 1] = q0; outRot[i4 + 2] = q1; outRot[i4 + 3] = q2;
      }
    }
    return cloudScene('SPZ', name.replace(/\.[^.]+$/, '') || 'Splat', turnSplats(out, false));
  }

  function gunzip(bytes) {
    const flags = bytes[3];
    let at = 10;
    if (flags & 4) at += 2 + (bytes[at] | (bytes[at + 1] << 8));
    for (const bit of [8, 16]) if (flags & bit) { while (at < bytes.length && bytes[at++]); }
    if (flags & 2) at += 2;
    const size = new DataView(bytes.buffer, bytes.byteOffset + bytes.length - 4, 4).getUint32(0, true);
    if (size > 1073741824) throw new Error('Compressed file is too large to preview');
    return inflateRaw(bytes.subarray(at, bytes.length - 8), size);
  }

  function decodeDataUriBytes(uri) {
    const m = /^data:[^;,]*;base64,(.+)$/i.exec(String(uri || '').trim());
    if (!m) return null;
    if (typeof Buffer === 'function') return new Uint8Array(Buffer.from(m[1], 'base64'));
    const bin = atob(m[1]);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  function mat4Mul(a, b) {
    const o = new Float64Array(16);
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
      }
    }
    return o;
  }

  function mat4FromNode(node) {
    if (Array.isArray(node.matrix) && node.matrix.length === 16) return Float64Array.from(node.matrix);
    const t = node.translation || [0, 0, 0];
    const [qx, qy, qz, qw] = node.rotation || [0, 0, 0, 1];
    const [sx, sy, sz] = node.scale || [1, 1, 1];
    const xx = qx * qx, yy = qy * qy, zz = qz * qz;
    const xy = qx * qy, xz = qx * qz, yz = qy * qz;
    const wx = qw * qx, wy = qw * qy, wz = qw * qz;
    return Float64Array.from([
      (1 - 2 * (yy + zz)) * sx, (2 * (xy + wz)) * sx, (2 * (xz - wy)) * sx, 0,
      (2 * (xy - wz)) * sy, (1 - 2 * (xx + zz)) * sy, (2 * (yz + wx)) * sy, 0,
      (2 * (xz + wy)) * sz, (2 * (yz - wx)) * sz, (1 - 2 * (xx + yy)) * sz, 0,
      t[0], t[1], t[2], 1,
    ]);
  }

  function mat4Invert(m) {
    const o = new Float64Array(16);
    const a = m[0], b = m[4], c = m[8], d = m[1], e = m[5], f = m[9], g = m[2], h = m[6], i = m[10];
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
    const det = a * A + b * B + c * C;
    const k = Math.abs(det) > 1e-30 ? 1 / det : 0;
    o[0] = A * k; o[4] = (c * h - b * i) * k; o[8] = (b * f - c * e) * k;
    o[1] = B * k; o[5] = (a * i - c * g) * k; o[9] = (c * d - a * f) * k;
    o[2] = C * k; o[6] = (b * g - a * h) * k; o[10] = (a * e - b * d) * k;
    o[12] = -(o[0] * m[12] + o[4] * m[13] + o[8] * m[14]);
    o[13] = -(o[1] * m[12] + o[5] * m[13] + o[9] * m[14]);
    o[14] = -(o[2] * m[12] + o[6] * m[13] + o[10] * m[14]);
    o[15] = 1;
    return o;
  }

  const mat4Det3 = (m) => m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  // glTF is Y-up; the viewer works Z-up: (x, y, z) -> (x, -z, y).
  const putPoint = (out, o, m, x, y, z) => {
    out[o] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[o + 1] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
    out[o + 2] = m[1] * x + m[5] * y + m[9] * z + m[13];
  };
  // Normals use the cofactor matrix so non-uniform scale and mirroring stay correct.
  const mat3NormalFromMat4 = (m, out) => {
    const c00 = m[5] * m[10] - m[9] * m[6], c01 = m[9] * m[2] - m[1] * m[10], c02 = m[1] * m[6] - m[5] * m[2];
    const det = m[0] * c00 + m[4] * c01 + m[8] * c02;
    const s = det < 0 ? -1 : 1;
    out[0] = c00 * s; out[1] = c01 * s; out[2] = c02 * s;
    out[3] = (m[8] * m[6] - m[4] * m[10]) * s; out[4] = (m[0] * m[10] - m[8] * m[2]) * s; out[5] = (m[4] * m[2] - m[0] * m[6]) * s;
    out[6] = (m[4] * m[9] - m[8] * m[5]) * s; out[7] = (m[8] * m[1] - m[0] * m[9]) * s; out[8] = (m[0] * m[5] - m[4] * m[1]) * s;
    return out;
  };
  const putNormalMat3 = (out, o, nMat, x, y, z) => {
    const nx = nMat[0] * x + nMat[1] * y + nMat[2] * z;
    const ny = nMat[3] * x + nMat[4] * y + nMat[5] * z;
    const nz = nMat[6] * x + nMat[7] * y + nMat[8] * z;
    const k = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    out[o] = nx * k; out[o + 1] = -nz * k; out[o + 2] = ny * k;
  };
  const putNormal = (out, o, m, x, y, z) => {
    const c00 = m[5] * m[10] - m[9] * m[6], c01 = m[9] * m[2] - m[1] * m[10], c02 = m[1] * m[6] - m[5] * m[2];
    const nx = c00 * x + c01 * y + c02 * z;
    const ny = (m[8] * m[6] - m[4] * m[10]) * x + (m[0] * m[10] - m[8] * m[2]) * y + (m[4] * m[2] - m[0] * m[6]) * z;
    const nz = (m[4] * m[9] - m[8] * m[5]) * x + (m[8] * m[1] - m[0] * m[9]) * y + (m[0] * m[5] - m[4] * m[1]) * z;
    const det = m[0] * c00 + m[4] * c01 + m[8] * c02;
    const k = (det < 0 ? -1 : 1) / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    out[o] = nx * k; out[o + 1] = -nz * k; out[o + 2] = ny * k;
  };

  function rigGlobals(nodes) {
    const out = new Array(nodes.length);
    const solve = (i, depth) => {
      if (out[i]) return out[i];
      const n = nodes[i], local = mat4FromNode(n);
      out[i] = n.parent >= 0 && depth < 256 ? mat4Mul(solve(n.parent, depth + 1), local) : local;
      return out[i];
    };
    for (let i = 0; i < nodes.length; i++) solve(i, 0);
    return out;
  }

  function skinMatrix(joints, weights, v, palette, out) {
    const v4 = v * 4;
    const w0 = weights[v4], w1 = weights[v4 + 1], w2 = weights[v4 + 2], w3 = weights[v4 + 3];
    const m0 = w0 ? palette[joints[v4]] : null;
    const m1 = w1 ? palette[joints[v4 + 1]] : null;
    const m2 = w2 ? palette[joints[v4 + 2]] : null;
    const m3 = w3 ? palette[joints[v4 + 3]] : null;
    const sum = (m0 ? w0 : 0) + (m1 ? w1 : 0) + (m2 ? w2 : 0) + (m3 ? w3 : 0);
    if (!(sum > 0)) return false;
    if (m0 && !m1 && !m2 && !m3) {
      for (let c = 0; c < 16; c++) out[c] = m0[c];
      return true;
    }
    const inv = Math.abs(sum - 1) > 1e-4 ? 1 / sum : 1;
    const s0 = m0 ? w0 * inv : 0, s1 = m1 ? w1 * inv : 0, s2 = m2 ? w2 * inv : 0, s3 = m3 ? w3 * inv : 0;
    for (let c = 0; c < 16; c++) {
      out[c] = (m0 ? m0[c] * s0 : 0) + (m1 ? m1[c] * s1 : 0) + (m2 ? m2[c] * s2 : 0) + (m3 ? m3[c] * s3 : 0);
    }
    return true;
  }

  function sampleChannel(ch, time) {
    const { times, values, size, interp } = ch;
    const last = times.length - 1;
    const cubic = interp === 'CUBICSPLINE';
    const out = new Array(size);
    if (time <= times[0]) {
      const o = (cubic ? 1 : 0) * size;
      for (let c = 0; c < size; c++) out[c] = values[o + c];
      return out;
    }
    if (time >= times[last]) {
      const o = (cubic ? last * 3 + 1 : last) * size;
      for (let c = 0; c < size; c++) out[c] = values[o + c];
      return out;
    }
    let lo = 0, hi = last;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (times[mid] <= time) lo = mid; else hi = mid; }
    const oa = (cubic ? lo * 3 + 1 : lo) * size;
    if (interp === 'STEP') {
      for (let c = 0; c < size; c++) out[c] = values[oa + c];
      return out;
    }
    const ob = (cubic ? hi * 3 + 1 : hi) * size;
    const dt = times[hi] - times[lo] || 1, t = (time - times[lo]) / dt;
    if (cubic) {
      const t2 = t * t, t3 = t2 * t;
      const h00 = 2 * t3 - 3 * t2 + 1, h10 = (t3 - 2 * t2 + t) * dt, h01 = 3 * t2 - 2 * t3, h11 = (t3 - t2) * dt;
      const ot0 = (lo * 3 + 2) * size, ot1 = (hi * 3) * size;
      for (let c = 0; c < size; c++) out[c] = h00 * values[oa + c] + h10 * values[ot0 + c] + h01 * values[ob + c] + h11 * values[ot1 + c];
    } else {
      const flip = size === 4 && (values[oa] * values[ob] + values[oa + 1] * values[ob + 1] + values[oa + 2] * values[ob + 2] + values[oa + 3] * values[ob + 3]) < 0 ? -1 : 1;
      for (let c = 0; c < size; c++) out[c] = values[oa + c] + (values[ob + c] * flip - values[oa + c]) * t;
    }
    if (size === 4) {
      const inv = 1 / (Math.sqrt(out[0] * out[0] + out[1] * out[1] + out[2] * out[2] + out[3] * out[3]) || 1);
      out[0] *= inv; out[1] *= inv; out[2] *= inv; out[3] *= inv;
    }
    return out;
  }

  const POSE_MAT_SCRATCH = new Float64Array(16);
  const POSE_NMAT_SCRATCH = new Float64Array(9);

  /** Evaluates one animation clip at `time`: new triangle positions and vertex normals for the whole scene. */
  function poseRig(scene, clipIndex, time, reuse?: { positions?: Float32Array; normals?: Float32Array | null }) {
    const rig = scene.rig, clip = rig?.clips?.[clipIndex];
    if (!clip) return null;
    const nodes = rig.nodes.map((n) => ({ ...n }));
    for (const ch of clip.channels) {
      const n = nodes[ch.node];
      if (n) { delete n.matrix; n[ch.path] = sampleChannel(ch, time); }
    }
    const globals = rigGlobals(nodes);
    const positions = reuse?.positions && reuse.positions.length === scene.positions.length
      ? (reuse.positions.set(scene.positions), reuse.positions)
      : new Float32Array(scene.positions);
    const normals = scene.vertexNormals
      ? (reuse?.normals && reuse.normals.length === scene.vertexNormals.length
        ? (reuse.normals.set(scene.vertexNormals), reuse.normals)
        : new Float32Array(scene.vertexNormals))
      : null;
    const m = POSE_MAT_SCRATCH;
    const nMat = POSE_NMAT_SCRATCH;
    for (const bind of rig.binds) {
      const p0 = bind.start * 9;
      if (bind.skin >= 0) {
        const skin = rig.skins[bind.skin];
        const palette = skin.joints.map((j, k) => mat4Mul(globals[j], skin.inverse[k]));
        if (bind.corners) {
          // Indexed unique-vertex skinning: skin each unique vertex once, then scatter to triangle corners.
          const uCount = (bind.local.length / 3) | 0;
          let uPos: Float32Array = bind._uPos;
          if (!uPos || uPos.length !== uCount * 3) uPos = bind._uPos = new Float32Array(uCount * 3);
          const wantN = Boolean(normals && bind.localNormals);
          let uNrm: Float32Array | null = wantN ? bind._uNrm : null;
          if (wantN && (!uNrm || uNrm.length !== uCount * 3)) uNrm = bind._uNrm = new Float32Array(uCount * 3);
          let uHit: Uint8Array = bind._uHit;
          if (!uHit || uHit.length !== uCount) uHit = bind._uHit = new Uint8Array(uCount);
          const loc = bind.local, locN = bind.localNormals, jArr = bind.joints, wArr = bind.weights;
          for (let v = 0; v < uCount; v++) {
            if (!skinMatrix(jArr, wArr, v, palette, m)) { uHit[v] = 0; continue; }
            uHit[v] = 1;
            const l = v * 3;
            const x = loc[l], y = loc[l + 1], z = loc[l + 2];
            uPos[l] = m[0] * x + m[4] * y + m[8] * z + m[12];
            uPos[l + 1] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
            uPos[l + 2] = m[1] * x + m[5] * y + m[9] * z + m[13];
            if (uNrm) putNormal(uNrm, l, m, locN[l], locN[l + 1], locN[l + 2]);
          }
          const corners = bind.corners, totalC = corners.length;
          for (let c = 0; c < totalC; c++) {
            const v = corners[c];
            if (!uHit[v]) continue;
            const src3 = v * 3, dst3 = p0 + c * 3;
            positions[dst3] = uPos[src3]; positions[dst3 + 1] = uPos[src3 + 1]; positions[dst3 + 2] = uPos[src3 + 2];
            if (uNrm) { normals[dst3] = uNrm[src3]; normals[dst3 + 1] = uNrm[src3 + 1]; normals[dst3 + 2] = uNrm[src3 + 2]; }
          }
        } else {
          const totalC = bind.count * 3;
          const loc = bind.local, locN = bind.localNormals, jArr = bind.joints, wArr = bind.weights;
          for (let v = 0; v < totalC; v++) {
            if (!skinMatrix(jArr, wArr, v, palette, m)) continue;
            const l = v * 3;
            putPoint(positions, p0 + l, m, loc[l], loc[l + 1], loc[l + 2]);
            if (normals && locN) putNormal(normals, p0 + l, m, locN[l], locN[l + 1], locN[l + 2]);
          }
        }
        continue;
      }
      const delta = mat4Mul(globals[bind.node], bind.inverse);
      let isIdent = true;
      for (let k = 0; k < 16; k++) {
        if (Math.abs(delta[k] - (k % 5 ? 0 : 1)) >= 1e-9) { isIdent = false; break; }
      }
      if (isIdent) continue;
      const src = scene.positions, srcN = scene.vertexNormals;
      const totalC = bind.count * 3;
      if (normals) mat3NormalFromMat4(delta, nMat);
      for (let v = 0; v < totalC; v++) {
        const o = p0 + v * 3;
        putPoint(positions, o, delta, src[o], src[o + 2], -src[o + 1]);
        if (normals) putNormalMat3(normals, o, nMat, srcN[o], srcN[o + 2], -srcN[o + 1]);
      }
    }
    return { positions, normals };
  }

  const imageMime = (bytes, fallback = '') => fallback || (bytes[0] === 0x89 ? 'image/png' : bytes[0] === 0xff ? 'image/jpeg' : bytes[0] === 0x52 ? 'image/webp' : 'application/octet-stream');

  function gltfMaterials(json) {
    const texture = (info) => {
      if (!info || info.index == null) return -1;
      const t = json.textures?.[info.index];
      return t ? (t.extensions?.EXT_texture_webp?.source ?? t.source ?? -1) : -1;
    };
    const list = (json.materials || []).map((m, i) => {
      const pbr = m.pbrMetallicRoughness || {};
      const split = m.extras?.clankerTextures || {};
      const mr = texture(pbr.metallicRoughnessTexture);
      const strength = m.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1;
      const wrap = json.samplers?.[json.textures?.[pbr.baseColorTexture?.index]?.sampler]?.wrapS;
      return {
        name: m.name || `Material ${i + 1}`,
        baseColor: pbr.baseColorFactor || [1, 1, 1, 1],
        metallic: pbr.metallicFactor ?? 1,
        roughness: pbr.roughnessFactor ?? 1,
        emissive: (m.emissiveFactor || [0, 0, 0]).map((v) => v * Math.min(8, strength)),
        normalScale: m.normalTexture?.scale ?? 1,
        occlusionStrength: m.occlusionTexture?.strength ?? 1,
        alphaMode: m.alphaMode || 'OPAQUE',
        alphaCutoff: m.alphaCutoff ?? 0.5,
        unlit: Boolean(m.extensions?.KHR_materials_unlit),
        clamp: wrap === 33071,
        baseColorTex: texture(pbr.baseColorTexture),
        // Roughness and metalness each name an image and a channel: glTF packs them in G and B of one image.
        roughnessTex: split.roughness ? texture(split.roughness) : mr, roughnessChannel: split.roughness ? split.roughness.channel | 0 : 1,
        metallicTex: split.metallic ? texture(split.metallic) : mr, metallicChannel: split.metallic ? split.metallic.channel | 0 : 2,
        normalTex: texture(m.normalTexture),
        emissiveTex: texture(m.emissiveTexture),
        occlusionTex: texture(m.occlusionTexture),
      };
    });
    list.push({ name: 'Default', baseColor: [0.8, 0.8, 0.8, 1], metallic: 0, roughness: 0.6, emissive: [0, 0, 0], normalScale: 1, occlusionStrength: 1, alphaMode: 'OPAQUE', alphaCutoff: 0.5, unlit: false, clamp: false, baseColorTex: -1, roughnessTex: -1, roughnessChannel: 1, metallicTex: -1, metallicChannel: 2, normalTex: -1, emissiveTex: -1, occlusionTex: -1 });
    return list;
  }

  function parseGLTF(input, name = 'model.glb') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    let json = null;
    let binChunk = null;
    const isGlb = bytes.length >= 12 && bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
    const dec = new TextDecoder();

    if (isGlb) {
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let off = 12;
      while (off + 8 <= bytes.length) {
        const len = dv.getUint32(off, true);
        const type = dv.getUint32(off + 4, true);
        off += 8;
        const slice = bytes.subarray(off, Math.min(bytes.length, off + len));
        if (type === 0x4e4f534a) json = JSON.parse(dec.decode(slice));
        else if (type === 0x004e4942) binChunk = slice;
        off += len;
      }
    } else {
      json = JSON.parse(dec.decode(bytes));
    }
    if (!json) throw new Error('Invalid glTF/GLB document');

    const buffers = (json.buffers || []).map((b, i) => (b.uri ? decodeDataUriBytes(b.uri) : i === 0 ? binChunk : null));
    const COMP_BYTES = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
    const COMP_ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
    const accessorCache = new Map();
    const readAccessor = (accIdx) => {
      if (accessorCache.has(accIdx)) return accessorCache.get(accIdx);
      const acc = json.accessors?.[accIdx];
      if (!acc) return null;
      const bv = json.bufferViews?.[acc.bufferView];
      const buf = bv ? buffers[bv.buffer || 0] : null;
      if (!buf) return null;
      const compCounts = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT2: 4, MAT3: 9, MAT4: 16 };
      const comps = compCounts[acc.type] || 1;
      const compBytes = COMP_BYTES[acc.componentType] || 1;
      const stride = bv.byteStride || comps * compBytes;
      const baseOff = (bv.byteOffset || 0) + (acc.byteOffset || 0);
      const n = acc.count * comps;
      const Arr = COMP_ARRAYS[acc.componentType] || Int8Array;
      let out;
      if (stride === comps * compBytes && baseOff + n * compBytes <= buf.byteLength) {
        // Tightly packed (every exporter we see): one bulk copy instead of a DataView read per component.
        const start = buf.byteOffset + baseOff;
        out = start % compBytes === 0
          ? new Arr(buf.buffer, start, n)
          : new Arr(buf.buffer.slice(start, start + n * compBytes));
      } else {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        out = new Float64Array(n);
        for (let i = 0; i < acc.count; i++) {
          const row = baseOff + i * stride;
          for (let c = 0; c < comps; c++) {
            const p = row + c * compBytes;
            if (acc.componentType === 5126) out[i * comps + c] = dv.getFloat32(p, true);
            else if (acc.componentType === 5125) out[i * comps + c] = dv.getUint32(p, true);
            else if (acc.componentType === 5123) out[i * comps + c] = dv.getUint16(p, true);
            else if (acc.componentType === 5121) out[i * comps + c] = dv.getUint8(p);
            else if (acc.componentType === 5122) out[i * comps + c] = dv.getInt16(p, true);
            else out[i * comps + c] = dv.getInt8(p);
          }
        }
      }
      const res = { data: out, count: acc.count, comps };
      accessorCache.set(accIdx, res);
      return res;
    };

    // Attribute read as floats: normalised integer accessors become 0..1 / -1..1.
    const readFloats = (accIdx) => {
      if (accIdx == null) return null;
      const acc = json.accessors?.[accIdx], raw = readAccessor(accIdx);
      if (!raw) return null;
      const scale = acc.normalized ? { 5120: 1 / 127, 5121: 1 / 255, 5122: 1 / 32767, 5123: 1 / 65535 }[acc.componentType] || 1 : 1;
      if (scale === 1) return raw;
      const src = raw.data, n = src.length, out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = src[i] * scale;
      return { data: out, count: raw.count, comps: raw.comps };
    };
    const materials = gltfMaterials(json);
    const surfaceParts = [];
    const wireParts = [];
    const clouds = [];
    const cameras = [];
    const rigNodes = (json.nodes || []).map((n) => ({
      parent: -1, ...(n.name ? { name: n.name } : {}), ...(n.matrix ? { matrix: n.matrix } : { translation: n.translation || [0, 0, 0], rotation: n.rotation || [0, 0, 0, 1], scale: n.scale || [1, 1, 1] }),
    }));
    (json.nodes || []).forEach((n, i) => { for (const c of n.children || []) if (rigNodes[c] && c !== i) rigNodes[c].parent = i; });
    const restGlobals = rigNodes.length ? rigGlobals(rigNodes) : [];
    const identity = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const skins = (json.skins || []).map((sk) => {
      const ibm = readFloats(sk.inverseBindMatrices);
      return { joints: sk.joints || [], inverse: (sk.joints || []).map((_, k) => (ibm ? Float64Array.from(ibm.data.subarray(k * 16, k * 16 + 16) as ArrayLike<number>) : identity)) };
    });
    const binds = [];
    const animated = Boolean(json.animations?.length);

    const parts = [];
    const triChunks = [];
    let triTotal = 0;
    const worldCache = new Map();
    const worldPositions = (posIdx, pos, m) => {
      const key = `${posIdx}:${Array.prototype.join.call(m, ',')}`;
      let w = worldCache.get(key);
      if (w) return w;
      const src = pos.data;
      w = new Float64Array(pos.count * 3);
      for (let v = 0; v < pos.count; v++) {
        const x = src[v * 3], y = src[v * 3 + 1], z = src[v * 3 + 2];
        w[v * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        w[v * 3 + 1] = -(m[2] * x + m[6] * y + m[10] * z + m[14]);
        w[v * 3 + 2] = m[1] * x + m[5] * y + m[9] * z + m[13];
      }
      worldCache.set(key, w);
      return w;
    };

    const emitCloud = (prim, m) => {
      const pos = readFloats(prim.attributes?.POSITION);
      if (!pos?.count) return;
      const ext = 'KHR_gaussian_splatting';
      const read = (key) => readFloats(prim.attributes[`${ext}:${key}`]);
      const rotation = prim.extensions?.[ext] ? read('ROTATION') : null, scale = rotation ? read('SCALE') : null, sh = rotation ? read('SH_DEGREE_0_COEF_0') : null;
      const color = readFloats(prim.attributes.COLOR_0);
      const n = pos.count;
      const splat = Boolean(rotation && scale);
      const cloud: any = splat ? emptySplats(n) : { kind: 'points', count: n, positions: new Float32Array(n * 3), colors: new Uint8Array(n * 4).fill(255) };
      const opacity = splat ? read('OPACITY') : null;
      const size = Math.cbrt(Math.abs(mat4Det3(m))) || 1;
      for (let i = 0; i < n; i++) {
        const x = pos.data[i * 3], y = pos.data[i * 3 + 1], z = pos.data[i * 3 + 2];
        cloud.positions[i * 3] = m[0] * x + m[4] * y + m[8] * z + m[12];
        cloud.positions[i * 3 + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
        cloud.positions[i * 3 + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
        for (let c = 0; c < 3; c++) {
          if (sh) cloud.colors[i * 4 + c] = byte((0.5 + SH_C0 * sh.data[i * 3 + c]) * 255);
          // COLOR_0 is linear; the cloud buffers hold display colours.
          else if (color) cloud.colors[i * 4 + c] = byte(Math.pow(Math.max(0, color.data[i * color.comps + c]), 1 / 2.2) * 255);
          if (splat) cloud.scales[i * 3 + c] = scale.data[i * 3 + c] * size;
        }
        if (splat) {
          cloud.colors[i * 4 + 3] = opacity ? byte(opacity.data[i] * 255) : 255;
          const r4 = i * 4;
          cloud.rotations[r4] = rotation.data[r4 + 3];
          cloud.rotations[r4 + 1] = rotation.data[r4];
          cloud.rotations[r4 + 2] = rotation.data[r4 + 1];
          cloud.rotations[r4 + 3] = rotation.data[r4 + 2];
        }
      }
      if (splat) turnSplats(cloud, false);
      else for (let i = 0; i < n; i++) { const y = cloud.positions[i * 3 + 1]; cloud.positions[i * 3 + 1] = -cloud.positions[i * 3 + 2]; cloud.positions[i * 3 + 2] = y; }
      clouds.push(cloud);
    };

    const emitMesh = (meshIdx, worldMat, label, nodeIdx = -1) => {
      const mesh = json.meshes?.[meshIdx];
      if (!mesh) return;
      const skinIdx = json.nodes?.[nodeIdx]?.skin ?? -1;
      for (let pi = 0; pi < (mesh.primitives || []).length; pi++) {
        const prim = mesh.primitives[pi];
        if (prim.mode === 0) { emitCloud(prim, worldMat); continue; }
        if (prim.mode === 1 && prim.extras?.clankerWire) {
          const pos = readAccessor(prim.attributes?.POSITION), idx = readAccessor(prim.indices);
          if (!pos || !idx) continue;
          const w = worldPositions(prim.attributes.POSITION, pos, worldMat), wire = new Float32Array(idx.count * 3);
          for (let i = 0; i < idx.count; i++) { const o = idx.data[i] * 3; wire[i * 3] = w[o]; wire[i * 3 + 1] = w[o + 1]; wire[i * 3 + 2] = w[o + 2]; }
          wireParts.push(wire);
          continue;
        }
        const strip = prim.mode === 5, fan = prim.mode === 6;
        if (prim.mode != null && prim.mode !== 4 && !strip && !fan) continue;
        const pos = readAccessor(prim.attributes?.POSITION);
        if (!pos) continue;
        const idx = prim.indices != null ? readAccessor(prim.indices) : null;
        const mat = prim.material != null ? json.materials?.[prim.material] : null;
        const cf = mat?.pbrMetallicRoughness?.baseColorFactor;
        const col = Array.isArray(cf) && cf.length >= 3 ? rgbHex(cf[0] * 255, cf[1] * 255, cf[2] * 255) : '';
        const pIdx = parts.length;
        const nodeFocus = Boolean(json.nodes?.[nodeIdx]?.extras?.clankerFocus || mesh.extras?.clankerFocus);
        parts.push({ id: `gltf-${pIdx + 1}`, name: mesh.name || label || `Mesh ${pIdx + 1}`, color: col, protoKey: `gltf:${meshIdx}:${pi}`, ...(nodeFocus ? { focus: true } : {}) });
        const id = idx?.data;
        const nRefs = idx ? idx.count : pos.count;
        const nTris = strip || fan ? Math.max(0, nRefs - 2) : Math.floor(nRefs / 3);
        const at = (k) => (id ? id[k] : k);
        const joints = skinIdx >= 0 ? readAccessor(prim.attributes.JOINTS_0) : null;
        const weights = joints ? readFloats(prim.attributes.WEIGHTS_0) : null;
        const skin = weights ? skins[skinIdx] : null;
        const srcNormals = readFloats(prim.attributes.NORMAL);
        // A skinned mesh ignores its node transform; the joints place it.
        let w;
        const palette = skin ? skin.joints.map((j, k) => mat4Mul(restGlobals[j] || identity, skin.inverse[k])) : null;
        const m = new Float64Array(16);
        const skinnedNormals = skin && srcNormals ? new Float32Array(pos.count * 3) : null;
        if (skin) {
          w = new Float64Array(pos.count * 3);
          for (let v = 0; v < pos.count; v++) {
            const use = skinMatrix(joints.data, weights.data, v, palette, m) ? m : worldMat;
            putPoint(w, v * 3, use, pos.data[v * 3], pos.data[v * 3 + 1], pos.data[v * 3 + 2]);
            if (skinnedNormals) putNormal(skinnedNormals, v * 3, use, srcNormals.data[v * 3], srcNormals.data[v * 3 + 1], srcNormals.data[v * 3 + 2]);
          }
        } else w = worldPositions(prim.attributes.POSITION, pos, worldMat);
        const mirrored = !skin && mat4Det3(worldMat) < 0;
        const corners = new Uint32Array(nTris * 3);
        for (let t = 0; t < nTris; t++) {
          let a = strip ? t : fan ? 0 : t * 3, b = strip || fan ? t + 1 : t * 3 + 1, c = strip || fan ? t + 2 : t * 3 + 2;
          if ((strip && t % 2 === 1) !== mirrored) { const swap = b; b = c; c = swap; }
          corners[t * 3] = at(a); corners[t * 3 + 1] = at(b); corners[t * 3 + 2] = at(c);
        }
        const posChunk = new Float32Array(nTris * 9);
        for (let t = 0; t < nTris; t++) {
          const a = corners[t * 3] * 3, b = corners[t * 3 + 1] * 3, c = corners[t * 3 + 2] * 3;
          const o = t * 9;
          posChunk[o] = w[a]; posChunk[o + 1] = w[a + 1]; posChunk[o + 2] = w[a + 2];
          posChunk[o + 3] = w[b]; posChunk[o + 4] = w[b + 1]; posChunk[o + 5] = w[b + 2];
          posChunk[o + 6] = w[c]; posChunk[o + 7] = w[c + 1]; posChunk[o + 8] = w[c + 2];
        }
        triChunks.push({ posChunk, nTris, pIdx });
        // cad solve stores raw SI displacement vectors alongside exaggerated positions.
        const fields = mesh.extras?.generator === 'cad solve' ? {
          meta: mesh.extras, stress: readFloats(prim.attributes._VON_MISES), displacement: readFloats(prim.attributes._DISPLACEMENT), face: readFloats(prim.attributes._FACE),
        } : null;
        surfaceParts.push({ fields, start: triTotal, count: nTris, corners, worldMat, normals: skinnedNormals ? null : srcNormals, skinnedNormals,
          uv: readFloats(prim.attributes.TEXCOORD_0), color: readFloats(prim.attributes.COLOR_0), material: prim.material ?? -1 });
        if (animated && nodeIdx >= 0) {
          if (skin) {
            // Store unique-vertex bind attributes + corner index table so poseRig skins each vertex once.
            const vc = pos.count;
            const local = new Float32Array(vc * 3);
            const localNormals = srcNormals ? new Float32Array(vc * 3) : null;
            const j4 = new Uint16Array(vc * 4), w4 = new Float32Array(vc * 4);
            for (let v = 0; v < vc * 3; v++) {
              local[v] = pos.data[v];
              if (localNormals) localNormals[v] = srcNormals.data[v];
            }
            for (let v = 0; v < vc * 4; v++) {
              j4[v] = joints.data[v];
              w4[v] = weights.data[v];
            }
            binds.push({ start: triTotal, count: nTris, node: nodeIdx, skin: skinIdx, local, localNormals, joints: j4, weights: w4, corners });
          } else binds.push({ start: triTotal, count: nTris, node: nodeIdx, skin: -1, inverse: mat4Invert(worldMat) });
        }
        triTotal += nTris;
      }
    };

    /** Expands the authored vertex attributes to one record per triangle corner, aligned with the triangle list. */
    const buildSurface = () => {
      const out: Record<string, any> = { materials, images: [], cameras };
      if (wireParts.length) {
        out.wireEdges = new Float32Array(wireParts.reduce((n, w) => n + w.length, 0));
        let o = 0;
        for (const w of wireParts) { out.wireEdges.set(w, o); o += w.length; }
      }
      if (clouds.length) {
        const same = clouds.filter((c) => c.kind === clouds[0].kind);
        const join = (key, size) => {
          const all = new same[0][key].constructor(same.reduce((n, c) => n + c.count, 0) * size);
          let o = 0;
          for (const c of same) { all.set(c[key], o); o += c[key].length; }
          return all;
        };
        out.cloud = { kind: same[0].kind, count: same.reduce((n, c) => n + c.count, 0), positions: join('positions', 3), colors: join('colors', 4),
          ...(same[0].kind === 'splat' ? { scales: join('scales', 3), rotations: join('rotations', 4) } : {}) };
        if (out.cloud.kind === 'points') shuffleCloud(out.cloud);
      }
      if (!triTotal) return out;
      const fields = surfaceParts.length === 1 && surfaceParts[0].fields;
      if (fields && fields.stress?.comps === 1 && fields.displacement?.comps === 3 && fields.stress.count === fields.displacement.count) {
        const stress = new Float32Array(triTotal * 3), displacement = new Float32Array(stress.length);
        const { corners, worldMat: wm } = surfaceParts[0], d = fields.displacement.data, sd = fields.stress.data;
        // Direction as well as size: the timeline plays the deformation back from the unloaded shape.
        const vectors = new Float32Array(triTotal * 9), faces = fields.face?.count === fields.stress.count ? new Int32Array(triTotal) : null;
        let ok = true;
        for (let i = 0; i < stress.length; i++) {
          const ci = corners[i], j = ci * 3;
          const sv = sd[ci];
          const dx = d[j], dy = d[j + 1], dz = d[j + 2];
          const dv = 1000 * Math.sqrt(dx * dx + dy * dy + dz * dz);
          if (!(Number.isFinite(sv) && sv >= 0 && Number.isFinite(dv))) { ok = false; break; }
          stress[i] = sv;
          displacement[i] = dv;
          vectors[i * 3] = wm[0] * dx + wm[4] * dy + wm[8] * dz;
          vectors[i * 3 + 1] = -(wm[2] * dx + wm[6] * dy + wm[10] * dz);
          vectors[i * 3 + 2] = wm[1] * dx + wm[5] * dy + wm[9] * dz;
          if (faces && i % 3 === 0) faces[i / 3] = fields.face.data[ci];
        }
        if (ok) out.fea = { stress, displacement, vectors, ...(faces ? { faces } : {}), meta: fields.meta };
      }
      out.triMaterials = new Int16Array(triTotal);
      const hasNormals = surfaceParts.some((p) => p.normals || p.skinnedNormals), hasUv = surfaceParts.some((p) => p.uv), hasColor = surfaceParts.some((p) => p.color);
      if (hasNormals) out.vertexNormals = new Float32Array(triTotal * 9);
      if (hasUv) out.uvs = new Float32Array(triTotal * 6);
      if (hasColor) out.vertexColors = new Uint8Array(triTotal * 12).fill(255);
      const nMat = new Float64Array(9);
      for (const p of surfaceParts) {
        const matIdx = p.material >= 0 && p.material < materials.length - 1 ? p.material : materials.length - 1;
        out.triMaterials.fill(matIdx, p.start, p.start + p.count);
        const xf = json.materials?.[p.material]?.pbrMetallicRoughness?.baseColorTexture?.extensions?.KHR_texture_transform;
        const cos = xf ? Math.cos(xf.rotation || 0) : 1, sin = xf ? Math.sin(xf.rotation || 0) : 0;
        const scX = xf?.scale?.[0] ?? 1, scY = xf?.scale?.[1] ?? 1, offX = xf?.offset?.[0] || 0, offY = xf?.offset?.[1] || 0;
        if (p.normals) mat3NormalFromMat4(p.worldMat, nMat);
        const pNormals = p.normals?.data, pSkinned = p.skinnedNormals, pUv = p.uv?.data, pCol = p.color?.data, pColComps = p.color?.comps || 0;
        const corners = p.corners, totalV = p.count * 3, dstBase = p.start * 3;
        for (let v = 0; v < totalV; v++) {
          const src = corners[v], dst = dstBase + v;
          if (pNormals) putNormalMat3(out.vertexNormals, dst * 3, nMat, pNormals[src * 3], pNormals[src * 3 + 1], pNormals[src * 3 + 2]);
          else if (pSkinned) {
            const s3 = src * 3, d3 = dst * 3;
            out.vertexNormals[d3] = pSkinned[s3]; out.vertexNormals[d3 + 1] = pSkinned[s3 + 1]; out.vertexNormals[d3 + 2] = pSkinned[s3 + 2];
          }
          if (pUv) {
            let u = pUv[src * 2], t = pUv[src * 2 + 1];
            if (xf) {
              const su = u * scX, sv = t * scY;
              u = cos * su + sin * sv + offX; t = -sin * su + cos * sv + offY;
            }
            out.uvs[dst * 2] = u; out.uvs[dst * 2 + 1] = t;
          }
          if (pCol) {
            const sc = src * pColComps, dc = dst * 4;
            for (let c = 0; c < pColComps; c++) out.vertexColors[dc + c] = byte(pCol[sc + c] * 255);
          }
        }
      }
      const used = new Set(materials.flatMap((m) => [m.baseColorTex, m.roughnessTex, m.metallicTex, m.normalTex, m.emissiveTex, m.occlusionTex]));
      let missing = 0;
      out.images = (json.images || []).map((img, i) => {
        if (!used.has(i)) return null;
        const bv = json.bufferViews?.[img.bufferView];
        const src = img.uri ? decodeDataUriBytes(img.uri) : bv && buffers[bv.buffer || 0]?.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
        if (!src?.length) { missing += 1; return null; }
        // slice(): a view would drag the whole file buffer through postMessage.
        return { mime: imageMime(src, img.mimeType), bytes: src.slice() };
      });
      if (missing) out.missingImages = missing;
      if (animated && binds.length) {
        const clips = json.animations.map((an, i) => {
          let duration = 0;
          const channels = (an.channels || []).flatMap((ch) => {
            const sampler = an.samplers?.[ch.sampler], path = ch.target?.path;
            if (!sampler || ch.target.node == null || !['translation', 'rotation', 'scale'].includes(path)) return [];
            const times = readFloats(sampler.input), values = readFloats(sampler.output);
            if (!times?.count || !values) return [];
            duration = Math.max(duration, times.data[times.count - 1]);
            return [{ node: ch.target.node, path, times: Float32Array.from(times.data as ArrayLike<number>), values: Float32Array.from(values.data as ArrayLike<number>), size: path === 'rotation' ? 4 : 3, interp: sampler.interpolation || 'LINEAR' }];
          });
          return { name: an.name || `Clip ${i + 1}`, duration, channels };
        }).filter((c) => c.channels.length && c.duration > 0);
        out.rig = { nodes: rigNodes, clips, skins, binds };
      }
      return out;
    };

    const ident = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const assemblyTree = [];
    const visit = (nodeIdx, parentMat) => {
      const node = json.nodes?.[nodeIdx];
      if (!node) return [];
      const world = mat4Mul(parentMat, mat4FromNode(node));
      const before = parts.length;
      if (node.mesh != null) emitMesh(node.mesh, world, node.name || '', nodeIdx);
      const cam = node.camera != null ? json.cameras?.[node.camera] : null;
      if (cam) {
        const eye = [0, 0, 0], forward = [0, 0, 0], up = [0, 0, 0];
        putPoint(eye, 0, world, 0, 0, 0);
        const rot = Float64Array.from(world); rot[12] = rot[13] = rot[14] = 0;
        putPoint(forward, 0, rot, 0, 0, -1);
        putPoint(up, 0, rot, 0, 1, 0);
        const fLen = Math.hypot(forward[0], forward[1], forward[2]) || 1;
        forward[0] /= fLen; forward[1] /= fLen; forward[2] /= fLen;
        const uLen = Math.hypot(up[0], up[1], up[2]) || 1;
        up[0] /= uLen; up[1] /= uLen; up[2] /= uLen;
        const ex = node.extras || {};
        let target = null;
        if (Array.isArray(ex.clankerTarget) && ex.clankerTarget.length === 3) {
          target = [0, 0, 0];
          putPoint(target, 0, ident, Number(ex.clankerTarget[0]) || 0, Number(ex.clankerTarget[1]) || 0, Number(ex.clankerTarget[2]) || 0);
        }
        cameras.push({
          name: node.name || cam.name || `Camera ${cameras.length + 1}`,
          eye, forward, up,
          ...(cam.type === 'orthographic' ? { ymag: cam.orthographic?.ymag || 1 } : { yfov: cam.perspective?.yfov || 0.7 }),
          ...(ex.clankerActive != null ? { active: Boolean(ex.clankerActive) } : {}),
          ...(ex.clankerDefaultCamera ? { isDefault: true } : {}),
          ...(target ? { target } : {}),
          ...(typeof ex.clankerTargetName === 'string' && ex.clankerTargetName ? { targetName: ex.clankerTargetName } : {}),
          ...(Number.isFinite(ex.clankerFocusDistance) && Number(ex.clankerFocusDistance) > 0 ? { focusDistance: Number(ex.clankerFocusDistance) } : {}),
        });
      }
      const ownParts = [];
      for (let idx = before; idx < parts.length; idx++) ownParts.push({ kind: 'part', part: idx });
      const childNodes = [];
      for (const ch of node.children || []) childNodes.push(...visit(ch, world));
      if (childNodes.length) {
        const all = [...ownParts, ...childNodes];
        if (all.length === 1 && all[0].kind === 'part') return all;
        return [{ kind: 'assembly', name: node.name || `Assembly ${nodeIdx + 1}`, children: all }];
      }
      return ownParts;
    };

    const sceneObj = json.scenes?.[json.scene || 0];
    if (sceneObj?.nodes?.length) {
      for (const n of sceneObj.nodes) assemblyTree.push(...visit(n, ident));
    } else if (json.meshes?.length) {
      for (let i = 0; i < json.meshes.length; i++) emitMesh(i, ident, name.replace(/\.[^.]+$/, ''));
    }

    const positions = new Float32Array(triTotal * 9);
    const triParts = new Int32Array(triTotal);
    let triOff = 0;
    for (const c of triChunks) {
      positions.set(c.posChunk, triOff * 9);
      triParts.fill(c.pIdx, triOff, triOff + c.nTris);
      triOff += c.nTris;
    }
    const fmt = isGlb ? 'GLB' : 'GLTF';
    const sourceProgram = detectSourceProgram([json.asset?.generator, json.asset?.copyright], { name, format: fmt });
    const surface = buildSurface();
    if (clouds.length && !parts.length) parts.push({ id: 'cloud-1', name: name.replace(/\.[^.]+$/, '') || 'Cloud', color: partColor(0) });
    return finalizeScene({ mode: '3d', format: fmt, unit: 'm', parts, positions, triParts, assemblyTree, sourceProgram, surface,
      note: json.asset?.extras?.clankerNote || (surface.missingImages ? `${surface.missingImages} external texture${surface.missingImages === 1 ? '' : 's'} not loaded` : '') });
  }

  function parseOFF(text, name = 'model.off') {
    const lines = String(text || '').split(/\r?\n/).map((l) => l.replace(/#.*$/, '').trim()).filter(Boolean);
    let li = 0;
    if (lines[0] && /^[CN4]*OFF$/i.test(lines[0])) li = 1;
    else if (lines[0] && /^[CN4]*OFF\s+/i.test(lines[0])) lines[0] = lines[0].replace(/^[CN4]*OFF\s+/i, '');
    const [nV, nF] = (lines[li++] || '').split(/\s+/).map(Number);
    const verts = [];
    for (let i = 0; i < nV && li < lines.length; i++, li++) {
      const t = lines[li].split(/\s+/).map(Number);
      verts.push([t[0] || 0, t[1] || 0, t[2] || 0]);
    }
    const triList = [];
    const parts = [{ id: 'off-1', name: name.replace(/\.[^.]+$/, '') || 'Mesh', color: partColor(0) }];
    for (let i = 0; i < nF && li < lines.length; i++, li++) {
      const t = lines[li].split(/\s+/).map(Number);
      const cnt = t[0] | 0;
      for (let k = 1; k + 1 < cnt; k++) {
        const a = verts[t[1]], b = verts[t[1 + k]], c = verts[t[2 + k]];
        if (a && b && c) triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], 0);
      }
    }
    return finalizeScene({ mode: '3d', format: 'OFF', parts, triList });
  }

  function parseAMF(text, name = 'model.amf') {
    const xml = String(text || '');
    const unitMap = { millimeter: 'mm', inch: 'in', feet: 'ft', meter: 'm', micron: 'µm' };
    const uMatch = /<amf\b[^>]*\bunit\s*=\s*["']([^"']+)["']/i.exec(xml);
    const unit = uMatch ? (unitMap[uMatch[1].toLowerCase()] || 'mm') : 'mm';
    const parts = [];
    const triList = [];
    const numTag = (src, tag) => {
      const m = new RegExp(`<${tag}>([^<]+)</${tag}>`, 'i').exec(src);
      return m ? Number(m[1].trim()) : 0;
    };
    const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
    let om;
    while ((om = objRe.exec(xml))) {
      const body = om[2];
      const verts = [];
      const vRe = /<vertex>([\s\S]*?)<\/vertex>/gi;
      let vm;
      while ((vm = vRe.exec(body))) {
        verts.push([numTag(vm[1], 'x'), numTag(vm[1], 'y'), numTag(vm[1], 'z')]);
      }
      const volRe = /<volume\b[^>]*>([\s\S]*?)<\/volume>/gi;
      let volm;
      while ((volm = volRe.exec(body))) {
        const pIdx = parts.length;
        const cMatch = /<color>([\s\S]*?)<\/color>/i.exec(volm[1]);
        const col = cMatch ? rgbHex(numTag(cMatch[1], 'r') * 255, numTag(cMatch[1], 'g') * 255, numTag(cMatch[1], 'b') * 255) : '';
        parts.push({ id: `amf-${pIdx + 1}`, name: `${name.replace(/\.[^.]+$/, '') || 'Volume'} ${pIdx + 1}`, color: col });
        const tRe = /<triangle>([\s\S]*?)<\/triangle>/gi;
        let tm;
        while ((tm = tRe.exec(volm[1]))) {
          const a = verts[numTag(tm[1], 'v1') | 0], b = verts[numTag(tm[1], 'v2') | 0], c = verts[numTag(tm[1], 'v3') | 0];
          if (a && b && c) triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], pIdx);
        }
      }
    }
    const amfHints = [];
    const amfMetaRe = /<metadata\b[^>]*>([\s\S]*?)<\/metadata>/gi;
    let amfM;
    while ((amfM = amfMetaRe.exec(xml.slice(0, Math.min(16384, xml.length))))) {
      const v = String(amfM[1] || '').trim();
      if (v) amfHints.push(v);
    }
    const sourceProgram = detectSourceProgram(amfHints, { name, format: 'AMF' });
    return finalizeScene({ mode: '3d', format: 'AMF', unit, parts, triList, sourceProgram });
  }

  function splitStepArgs(str) {
    const out = [];
    let cur = '', depth = 0, inStr = false;
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (inStr) {
        cur += ch;
        if (ch === "'" && str[i + 1] === "'") cur += str[++i];
        else if (ch === "'") inStr = false;
      } else if (ch === "'") { inStr = true; cur += ch; }
      else if (ch === '(') { depth += 1; cur += ch; }
      else if (ch === ')') { depth -= 1; cur += ch; }
      else if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
    if (cur.trim() !== '') out.push(cur.trim());
    return out;
  }

  function stepStr(tok) {
    const s = String(tok || '').trim();
    return s.startsWith("'") && s.endsWith("'") ? s.slice(1, -1).replace(/''/g, "'") : '';
  }

  function stepRef(tok) {
    const m = /^#(\d+)$/.exec(String(tok || '').trim());
    return m ? Number(m[1]) : 0;
  }

  function stepRefs(tok) {
    const s = String(tok || '').trim();
    if (!s.startsWith('(') || !s.endsWith(')')) return [];
    return splitStepArgs(s.slice(1, -1)).map(stepRef).filter(Boolean);
  }

  function stepNums(tok) {
    const s = String(tok || '').trim();
    if (!s.startsWith('(') || !s.endsWith(')')) return [];
    return splitStepArgs(s.slice(1, -1)).map(Number);
  }

  function stepNestedList(tok) {
    const s = String(tok || '').trim();
    if (!s.startsWith('(') || !s.endsWith(')')) return [];
    return splitStepArgs(s.slice(1, -1));
  }

  function parseComplexStep(raw) {
    const subs = new Map();
    let i = 0;
    while (i < raw.length) {
      while (i < raw.length && /\s/.test(raw[i])) i += 1;
      const start = i;
      while (i < raw.length && /[A-Z0-9_]/i.test(raw[i])) i += 1;
      const name = raw.slice(start, i).toUpperCase();
      while (i < raw.length && /\s/.test(raw[i])) i += 1;
      if (!name || raw[i] !== '(') { i += 1; continue; }
      let depth = 0, inStr = false;
      const argStart = i + 1;
      for (; i < raw.length; i++) {
        const ch = raw[i];
        if (inStr) {
          if (ch === "'" && raw[i + 1] === "'") i += 1;
          else if (ch === "'") inStr = false;
        } else if (ch === "'") inStr = true;
        else if (ch === '(') depth += 1;
        else if (ch === ')') { depth -= 1; if (depth === 0) break; }
      }
      subs.set(name, splitStepArgs(raw.slice(argStart, i)));
      i += 1;
    }
    return subs;
  }

  function expandKnots(mults, knots) {
    const out = [];
    const len = Math.min(mults.length, knots.length);
    for (let i = 0; i < len; i++) {
      const m = Math.max(1, Math.round(mults[i]));
      for (let k = 0; k < m; k++) out.push(knots[i]);
    }
    return out;
  }

  function parseSTEP(text, name = 'model.step') {
    const cleanText = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
    const dataIdx = cleanText.search(/\bDATA\s*;/i);
    const body = dataIdx >= 0 ? cleanText.slice(dataIdx + 5) : cleanText;
    const entities = new Map();

    let idx = 0;
    while (idx < body.length) {
      const hash = body.indexOf('#', idx);
      if (hash < 0) break;
      const eq = body.indexOf('=', hash + 1);
      if (eq < 0) break;
      const id = Number(body.slice(hash + 1, eq).trim());
      if (!Number.isInteger(id)) { idx = hash + 1; continue; }
      let end = eq + 1, inStr = false;
      for (; end < body.length; end++) {
        const ch = body[end];
        if (inStr) {
          if (ch === "'" && body[end + 1] === "'") end += 1;
          else if (ch === "'") inStr = false;
        } else if (ch === "'") inStr = true;
        else if (ch === ';') break;
      }
      const rhs = body.slice(eq + 1, end).trim();
      idx = end + 1;
      if (rhs.startsWith('(') && rhs.endsWith(')')) {
        const subs = parseComplexStep(rhs.slice(1, -1));
        const primary = subs.has('B_SPLINE_SURFACE') ? 'B_SPLINE_SURFACE'
          : subs.has('B_SPLINE_CURVE') ? 'B_SPLINE_CURVE'
          : subs.has('SI_UNIT') ? 'SI_UNIT'
          : subs.has('CONVERSION_BASED_UNIT') ? 'CONVERSION_BASED_UNIT'
          : [...subs.keys()][0] || 'COMPLEX';
        entities.set(id, { type: primary, args: subs.get(primary) || [], subs });
      } else {
        const pOpen = rhs.indexOf('(');
        const pClose = rhs.lastIndexOf(')');
        if (pOpen > 0 && pClose > pOpen) {
          entities.set(id, { type: rhs.slice(0, pOpen).trim().toUpperCase(), args: splitStepArgs(rhs.slice(pOpen + 1, pClose)), subs: null });
        }
      }
    }

    let unit = 'mm';
    for (const e of entities.values()) {
      if (e.type === 'CONVERSION_BASED_UNIT' || e.subs?.has('CONVERSION_BASED_UNIT')) {
        const a = e.subs?.get('CONVERSION_BASED_UNIT') || e.args;
        if (/inch/i.test(stepStr(a[0]))) unit = 'in';
      } else if (e.type === 'SI_UNIT' || e.subs?.has('SI_UNIT')) {
        const a = e.subs?.get('SI_UNIT') || e.args;
        if (/\.METRE\./i.test(a[1] || '')) {
          if (/\.MILLI\./i.test(a[0] || '')) unit = 'mm';
          else if (/\.CENTI\./i.test(a[0] || '')) unit = 'cm';
          else if (a[0] === '$') unit = 'm';
        }
      }
    }

    const pointOf = (id) => {
      const e = entities.get(id);
      if (!e) return null;
      if (e.type === 'CARTESIAN_POINT') {
        const nums = stepNums(e.args[1]);
        return nums.length >= 2 ? [nums[0] || 0, nums[1] || 0, nums[2] || 0] : null;
      }
      if (e.type === 'VERTEX_POINT') return pointOf(stepRef(e.args[1]));
      return null;
    };

    const dirOf = (id) => {
      const e = entities.get(id);
      if (!e || e.type !== 'DIRECTION') return null;
      const nums = stepNums(e.args[1]);
      if (nums.length < 3) return null;
      const len = Math.hypot(nums[0], nums[1], nums[2]) || 1;
      return [nums[0] / len, nums[1] / len, nums[2] / len];
    };

    const axisFrame = (id) => {
      const e = entities.get(id);
      if (!e || e.type !== 'AXIS2_PLACEMENT_3D') return null;
      const origin = pointOf(stepRef(e.args[1])) || [0, 0, 0];
      const z = dirOf(stepRef(e.args[2])) || [0, 0, 1];
      let x = dirOf(stepRef(e.args[3]));
      if (!x) x = Math.abs(z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const dot = x[0] * z[0] + x[1] * z[1] + x[2] * z[2];
      x = [x[0] - dot * z[0], x[1] - dot * z[1], x[2] - dot * z[2]];
      const xLen = Math.hypot(x[0], x[1], x[2]) || 1;
      x = [x[0] / xLen, x[1] / xLen, x[2] / xLen];
      const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
      return { origin, x, y, z };
    };

    const cadCircles = [];
    const seenCircleEdges = new Set();

    const sampleEdgeCurve = (edgeId, forward) => {
      const ec = entities.get(edgeId);
      if (!ec || ec.type !== 'EDGE_CURVE') return null;
      const pStart = pointOf(stepRef(ec.args[1]));
      const pEnd = pointOf(stepRef(ec.args[2]));
      let geom = entities.get(stepRef(ec.args[3]));
      if (geom && (geom.type === 'SURFACE_CURVE' || geom.type === 'SEAM_CURVE' || geom.type === 'INTERSECTION_CURVE')) {
        geom = entities.get(stepRef(geom.args[1]));
      }
      const sameSense = String(ec.args[4] || '.T.').toUpperCase() !== '.F.';
      let pts = null;

      if (geom?.type === 'CIRCLE') {
        const frame = axisFrame(stepRef(geom.args[1]));
        const r = Number(geom.args[2]);
        if (frame && Number.isFinite(r) && r > 0) {
          const angleOf = (p) => {
            const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
            return Math.atan2(dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2], dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2]);
          };
          let a0 = pStart ? angleOf(pStart) : 0;
          let a1 = pEnd ? angleOf(pEnd) : Math.PI * 2;
          const closed = !pStart || !pEnd || Math.hypot(pStart[0] - pEnd[0], pStart[1] - pEnd[1], pStart[2] - pEnd[2]) < 1e-5;
          let sweep = closed ? (sameSense ? Math.PI * 2 : -Math.PI * 2) : a1 - a0;
          if (!closed) {
            if (sameSense && sweep <= 0) sweep += Math.PI * 2;
            if (!sameSense && sweep >= 0) sweep -= Math.PI * 2;
          }
          if (!seenCircleEdges.has(edgeId) && Math.abs(sweep) >= Math.PI * 0.45) {
            seenCircleEdges.add(edgeId);
            cadCircles.push({
              center: frame.origin,
              normal: frame.z,
              axisX: frame.x,
              axisY: frame.y,
              radius: r,
              diameter: r * 2,
              full: closed,
              exact: true,
            });
          }
          const segs = Math.max(12, Math.min(48, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 48)));
          pts = [];
          for (let i = 0; i <= segs; i++) {
            const a = a0 + (sweep * i) / segs;
            const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
            pts.push([
              frame.origin[0] + frame.x[0] * ca + frame.y[0] * sa,
              frame.origin[1] + frame.x[1] * ca + frame.y[1] * sa,
              frame.origin[2] + frame.x[2] * ca + frame.y[2] * sa,
            ]);
          }
        }
      } else if (geom?.type === 'ELLIPSE') {
        const frame = axisFrame(stepRef(geom.args[1]));
        const r1 = Number(geom.args[2]), r2 = Number(geom.args[3]);
        if (frame && r1 > 0 && r2 > 0) {
          const angleOf = (p) => {
            const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
            return Math.atan2((dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2]) / r2, (dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2]) / r1);
          };
          const a0 = pStart ? angleOf(pStart) : 0;
          const a1 = pEnd ? angleOf(pEnd) : Math.PI * 2;
          const closed = !pStart || !pEnd || Math.hypot(pStart[0] - pEnd[0], pStart[1] - pEnd[1], pStart[2] - pEnd[2]) < 1e-5;
          let sweep = closed ? (sameSense ? Math.PI * 2 : -Math.PI * 2) : a1 - a0;
          if (!closed) {
            if (sameSense && sweep <= 0) sweep += Math.PI * 2;
            if (!sameSense && sweep >= 0) sweep -= Math.PI * 2;
          }
          const segs = 48;
          pts = [];
          for (let i = 0; i <= segs; i++) {
            const a = a0 + (sweep * i) / segs;
            const ca = Math.cos(a) * r1, sa = Math.sin(a) * r2;
            pts.push([
              frame.origin[0] + frame.x[0] * ca + frame.y[0] * sa,
              frame.origin[1] + frame.x[1] * ca + frame.y[1] * sa,
              frame.origin[2] + frame.x[2] * ca + frame.y[2] * sa,
            ]);
          }
        }
      } else if (geom && (geom.type.includes('B_SPLINE_CURVE') || geom.subs?.has('B_SPLINE_CURVE'))) {
        const bsc = geom.subs?.get('B_SPLINE_CURVE') || geom.args;
        const offset = geom.subs ? 0 : 1;
        const degree = Number(bsc[offset]) || 3;
        const ctrl = stepRefs(bsc[offset + 1]).map(pointOf).filter(Boolean);
        let knots = null;
        if (geom.subs?.has('B_SPLINE_CURVE_WITH_KNOTS')) {
          const ka = geom.subs.get('B_SPLINE_CURVE_WITH_KNOTS');
          knots = expandKnots(stepNums(ka[0]), stepNums(ka[1]));
        } else if (geom.type === 'B_SPLINE_CURVE_WITH_KNOTS') {
          knots = expandKnots(stepNums(geom.args[5]), stepNums(geom.args[6]));
        }
        const weights = geom.subs?.has('RATIONAL_B_SPLINE_CURVE') ? stepNums(geom.subs.get('RATIONAL_B_SPLINE_CURVE')[0]) : null;
        if (ctrl.length >= 2) pts = evalNurbsCurve(ctrl, degree, knots, weights, Math.min(36, Math.max(12, ctrl.length * 4)));
      }

      if (!pts && pStart && pEnd) pts = [pStart, pEnd];
      if (!pts) return null;
      return forward ? pts : [...pts].reverse();
    };

    const evalSurfaceNormal = (surf, sameSense, pt) => {
      if (!surf || !pt) return null;
      const flip = (v) => (sameSense ? v : [-v[0], -v[1], -v[2]]);
      const norm = (x, y, z) => {
        const l = Math.hypot(x, y, z);
        return l > 1e-9 ? flip([x / l, y / l, z / l]) : null;
      };
      if (surf.type === 'PLANE') {
        const f = axisFrame(stepRef(surf.args[1]));
        return f ? flip(f.z) : null;
      }
      if (surf.type === 'CYLINDRICAL_SURFACE') {
        const f = axisFrame(stepRef(surf.args[1]));
        if (!f) return null;
        const dx = pt[0] - f.origin[0], dy = pt[1] - f.origin[1], dz = pt[2] - f.origin[2];
        const z = dx * f.z[0] + dy * f.z[1] + dz * f.z[2];
        return norm(dx - f.z[0] * z, dy - f.z[1] * z, dz - f.z[2] * z);
      }
      if (surf.type === 'CONICAL_SURFACE') {
        const f = axisFrame(stepRef(surf.args[1]));
        const semi = Number(surf.args[3]);
        if (!f || !Number.isFinite(semi)) return null;
        const dx = pt[0] - f.origin[0], dy = pt[1] - f.origin[1], dz = pt[2] - f.origin[2];
        const z = dx * f.z[0] + dy * f.z[1] + dz * f.z[2];
        const rx = dx - f.z[0] * z, ry = dy - f.z[1] * z, rz = dz - f.z[2] * z;
        const rl = Math.hypot(rx, ry, rz);
        if (rl < 1e-9) return null;
        const c = Math.cos(semi), s = Math.sin(semi);
        return norm((rx / rl) * c - f.z[0] * s, (ry / rl) * c - f.z[1] * s, (rz / rl) * c - f.z[2] * s);
      }
      if (surf.type === 'SPHERICAL_SURFACE') {
        const f = axisFrame(stepRef(surf.args[1]));
        return f ? norm(pt[0] - f.origin[0], pt[1] - f.origin[1], pt[2] - f.origin[2]) : null;
      }
      if (surf.type === 'TOROIDAL_SURFACE') {
        const f = axisFrame(stepRef(surf.args[1]));
        const R = Number(surf.args[2]);
        if (!f || !(R > 0)) return null;
        const dx = pt[0] - f.origin[0], dy = pt[1] - f.origin[1], dz = pt[2] - f.origin[2];
        const z = dx * f.z[0] + dy * f.z[1] + dz * f.z[2];
        const rx = dx - f.z[0] * z, ry = dy - f.z[1] * z, rz = dz - f.z[2] * z;
        const rl = Math.hypot(rx, ry, rz);
        if (rl < 1e-9) return null;
        const cx = f.origin[0] + (rx / rl) * R, cy = f.origin[1] + (ry / rl) * R, cz = f.origin[2] + (rz / rl) * R;
        return norm(pt[0] - cx, pt[1] - cy, pt[2] - cz);
      }
      return null;
    };

    const stepEdgeFaces = new Map();

    const sampleFaceLoops = (faceEntity) => {
      const boundRefs = stepRefs(faceEntity.args[1]);
      const loops = [];
      for (const bId of boundRefs) {
        const b = entities.get(bId);
        if (!b) continue;
        const loop = entities.get(stepRef(b.args[1]));
        if (!loop || loop.type !== 'EDGE_LOOP') continue;
        const oeRefs = stepRefs(loop.args[1]);
        const ring = [];
        const loopEdges = [];
        for (const oeId of oeRefs) {
          const oe = entities.get(oeId);
          if (!oe || oe.type !== 'ORIENTED_EDGE') continue;
          const orient = String(oe.args[4] || '.T.').toUpperCase() !== '.F.';
          const ecId = stepRef(oe.args[3]);
          const pts = sampleEdgeCurve(ecId, orient);
          if (!pts || pts.length < 2) continue;
          loopEdges.push({ ecId, pts });
          if (!ring.length) ring.push(...pts);
          else ring.push(...pts.slice(1));
        }
        if (ring.length >= 3) loops.push({ isOuter: b.type === 'FACE_OUTER_BOUND', ring, loopEdges });
      }
      return loops;
    };

    const parts = [];
    const triList = [];
    const triFacesList = [];
    const edges = [];
    const cadFaces = [];
    const seenFaces = new Set();

    const angularSpan = (angles) => {
      if (!angles.length) return { start: 0, sweep: Math.PI * 2, full: true };
      const sorted = [...angles].sort((a, b) => a - b);
      let maxGap = (sorted[0] + Math.PI * 2) - sorted[sorted.length - 1];
      let gapIdx = sorted.length - 1;
      for (let i = 0; i + 1 < sorted.length; i++) {
        const g = sorted[i + 1] - sorted[i];
        if (g > maxGap) { maxGap = g; gapIdx = i; }
      }
      const full = maxGap < Math.PI * 0.35;
      const start = full ? 0 : sorted[(gapIdx + 1) % sorted.length];
      const sweep = full ? Math.PI * 2 : (Math.PI * 2 - maxGap);
      return { start, sweep, full };
    };

    const tessellateAnalyticSurface = (surf, loops, pIdx, faceIdx, sameSense) => {
      const allPts = loops.flatMap((l) => l.ring);
      if (!surf || !allPts.length) return false;

      if (surf.type === 'CYLINDRICAL_SURFACE') {
        const frame = axisFrame(stepRef(surf.args[1]));
        const r = Number(surf.args[2]);
        if (!frame || !(r > 0)) return false;
        let zMin = Infinity, zMax = -Infinity;
        const angles = [];
        for (const p of allPts) {
          const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
          const z = dx * frame.z[0] + dy * frame.z[1] + dz * frame.z[2];
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
          angles.push(Math.atan2(dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2], dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2]));
        }
        if (!(zMax - zMin > 1e-6)) return false;
        const { start: a0, sweep } = angularSpan(angles);
        const segs = Math.max(12, Math.min(48, Math.ceil((sweep / (Math.PI * 2)) * 48)));
        const grid = [[], []];
        for (let i = 0; i <= segs; i++) {
          const a = a0 + (sweep * i) / segs;
          const ca = Math.cos(a) * r, sa = Math.sin(a) * r;
          const bx = frame.origin[0] + frame.x[0] * ca + frame.y[0] * sa;
          const by = frame.origin[1] + frame.x[1] * ca + frame.y[1] * sa;
          const bz = frame.origin[2] + frame.x[2] * ca + frame.y[2] * sa;
          grid[0].push([bx + frame.z[0] * zMin, by + frame.z[1] * zMin, bz + frame.z[2] * zMin]);
          grid[1].push([bx + frame.z[0] * zMax, by + frame.z[1] * zMax, bz + frame.z[2] * zMax]);
        }
        if (!sameSense) grid.reverse();
        emitGridTriangles(grid, pIdx, faceIdx, triList, triFacesList);
        const zMid = (zMin + zMax) * 0.5;
        cadFaces[faceIdx] = {
          kind: 'cylinder',
          exact: true,
          part: pIdx,
          axisOrigin: [frame.origin[0] + frame.z[0] * zMid, frame.origin[1] + frame.z[1] * zMid, frame.origin[2] + frame.z[2] * zMid],
          axisDir: frame.z,
          radius: r,
          diameter: r * 2,
          isHole: !sameSense,
          zMin,
          zMax,
        };
        return true;
      }

      if (surf.type === 'CONICAL_SURFACE') {
        const frame = axisFrame(stepRef(surf.args[1]));
        const r0 = Number(surf.args[2]), semi = Number(surf.args[3]);
        if (!frame || !Number.isFinite(r0) || !Number.isFinite(semi)) return false;
        let zMin = Infinity, zMax = -Infinity;
        const angles = [];
        for (const p of allPts) {
          const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
          const z = dx * frame.z[0] + dy * frame.z[1] + dz * frame.z[2];
          if (z < zMin) zMin = z;
          if (z > zMax) zMax = z;
          const lx = dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2];
          const ly = dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2];
          if (Math.hypot(lx, ly) > 1e-6) angles.push(Math.atan2(ly, lx));
        }
        if (!(zMax - zMin > 1e-6)) return false;
        const { start: a0, sweep } = angularSpan(angles);
        const segs = Math.max(8, Math.min(48, Math.ceil((sweep / (Math.PI * 2)) * 48)));
        const rA = Math.max(0, r0 + zMin * Math.tan(semi));
        const rB = Math.max(0, r0 + zMax * Math.tan(semi));
        const grid = [[], []];
        for (let i = 0; i <= segs; i++) {
          const a = a0 + (sweep * i) / segs;
          const ca = Math.cos(a), sa = Math.sin(a);
          grid[0].push([
            frame.origin[0] + frame.z[0] * zMin + (frame.x[0] * ca + frame.y[0] * sa) * rA,
            frame.origin[1] + frame.z[1] * zMin + (frame.x[1] * ca + frame.y[1] * sa) * rA,
            frame.origin[2] + frame.z[2] * zMin + (frame.x[2] * ca + frame.y[2] * sa) * rA,
          ]);
          grid[1].push([
            frame.origin[0] + frame.z[0] * zMax + (frame.x[0] * ca + frame.y[0] * sa) * rB,
            frame.origin[1] + frame.z[1] * zMax + (frame.x[1] * ca + frame.y[1] * sa) * rB,
            frame.origin[2] + frame.z[2] * zMax + (frame.x[2] * ca + frame.y[2] * sa) * rB,
          ]);
        }
        if (!sameSense) grid.reverse();
        emitGridTriangles(grid, pIdx, faceIdx, triList, triFacesList);
        cadFaces[faceIdx] = { kind: 'cone', exact: true, part: pIdx, axisOrigin: frame.origin, axisDir: frame.z, radius: Math.max(rA, rB), diameter: Math.max(rA, rB) * 2, semiAngle: semi };
        return true;
      }

      if (surf.type === 'SPHERICAL_SURFACE') {
        const frame = axisFrame(stepRef(surf.args[1]));
        const r = Number(surf.args[2]);
        if (!frame || !(r > 0)) return false;
        const ths = [];
        let phiMin = Infinity, phiMax = -Infinity;
        for (const p of allPts) {
          const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
          const lx = dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2];
          const ly = dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2];
          const lz = dx * frame.z[0] + dy * frame.z[1] + dz * frame.z[2];
          const rho = Math.hypot(lx, ly);
          const phi = Math.atan2(lz, rho);
          if (phi < phiMin) phiMin = phi;
          if (phi > phiMax) phiMax = phi;
          if (rho > 1e-6) ths.push(Math.atan2(ly, lx));
        }
        const thSpan = angularSpan(ths);
        if (!(phiMax - phiMin > 1e-5)) { phiMin = -Math.PI / 2; phiMax = Math.PI / 2; }
        const segU = Math.max(6, Math.min(28, Math.ceil((thSpan.sweep / (Math.PI * 2)) * 28)));
        const segV = Math.max(6, Math.min(16, Math.ceil(((phiMax - phiMin) / Math.PI) * 16)));
        const grid = [];
        for (let iv = 0; iv <= segV; iv++) {
          const phi = phiMin + ((phiMax - phiMin) * iv) / segV;
          const cp = Math.cos(phi) * r, sp = Math.sin(phi) * r;
          const row = [];
          for (let iu = 0; iu <= segU; iu++) {
            const th = thSpan.start + (thSpan.sweep * iu) / segU;
            const cx = Math.cos(th) * cp, cy = Math.sin(th) * cp;
            row.push([
              frame.origin[0] + frame.x[0] * cx + frame.y[0] * cy + frame.z[0] * sp,
              frame.origin[1] + frame.x[1] * cx + frame.y[1] * cy + frame.z[1] * sp,
              frame.origin[2] + frame.x[2] * cx + frame.y[2] * cy + frame.z[2] * sp,
            ]);
          }
          grid.push(row);
        }
        if (!sameSense) grid.reverse();
        emitGridTriangles(grid, pIdx, faceIdx, triList, triFacesList);
        cadFaces[faceIdx] = { kind: 'sphere', exact: true, part: pIdx, center: frame.origin, radius: r, diameter: r * 2 };
        return true;
      }

      if (surf.type === 'TOROIDAL_SURFACE') {
        const frame = axisFrame(stepRef(surf.args[1]));
        const R = Number(surf.args[2]), r = Number(surf.args[3]);
        if (!frame || !(R > 0) || !(r > 0)) return false;
        const us = [], vs = [];
        for (const p of allPts) {
          const dx = p[0] - frame.origin[0], dy = p[1] - frame.origin[1], dz = p[2] - frame.origin[2];
          const lx = dx * frame.x[0] + dy * frame.x[1] + dz * frame.x[2];
          const ly = dx * frame.y[0] + dy * frame.y[1] + dz * frame.y[2];
          const lz = dx * frame.z[0] + dy * frame.z[1] + dz * frame.z[2];
          const rho = Math.hypot(lx, ly);
          if (rho > 1e-6) us.push(Math.atan2(ly, lx));
          vs.push(Math.atan2(lz, rho - R));
        }
        const uSpan = angularSpan(us);
        const vSpan = angularSpan(vs);
        const segU = Math.max(6, Math.min(32, Math.ceil((uSpan.sweep / (Math.PI * 2)) * 32)));
        const segV = Math.max(6, Math.min(16, Math.ceil((vSpan.sweep / (Math.PI * 2)) * 16)));
        const grid = [];
        for (let iv = 0; iv <= segV; iv++) {
          const v = vSpan.start + (vSpan.sweep * iv) / segV;
          const ringR = R + r * Math.cos(v), zOff = r * Math.sin(v);
          const row = [];
          for (let iu = 0; iu <= segU; iu++) {
            const u = uSpan.start + (uSpan.sweep * iu) / segU;
            const cx = Math.cos(u) * ringR, cy = Math.sin(u) * ringR;
            row.push([
              frame.origin[0] + frame.x[0] * cx + frame.y[0] * cy + frame.z[0] * zOff,
              frame.origin[1] + frame.x[1] * cx + frame.y[1] * cy + frame.z[1] * zOff,
              frame.origin[2] + frame.x[2] * cx + frame.y[2] * cy + frame.z[2] * zOff,
            ]);
          }
          grid.push(row);
        }
        if (!sameSense) grid.reverse();
        emitGridTriangles(grid, pIdx, faceIdx, triList, triFacesList);
        cadFaces[faceIdx] = { kind: 'torus', exact: true, part: pIdx, center: frame.origin, axisDir: frame.z, majorRadius: R, radius: r, diameter: r * 2 };
        return true;
      }

      if (surf.type.includes('B_SPLINE_SURFACE') || surf.subs?.has('B_SPLINE_SURFACE')) {
        const bss = surf.subs?.get('B_SPLINE_SURFACE') || surf.args;
        const o = surf.subs ? 0 : 1;
        const degU = Number(bss[o]) || 3;
        const degV = Number(bss[o + 1]) || 3;
        const rawRows = stepNestedList(bss[o + 2]);
        const ctrlGrid = rawRows.map((rowTok) => stepRefs(rowTok).map(pointOf).filter(Boolean)).filter((r) => r.length >= 2);
        if (ctrlGrid.length < 2) return false;
        let knotsU = null, knotsV = null;
        if (surf.subs?.has('B_SPLINE_SURFACE_WITH_KNOTS')) {
          const ka = surf.subs.get('B_SPLINE_SURFACE_WITH_KNOTS');
          knotsU = expandKnots(stepNums(ka[0]), stepNums(ka[2]));
          knotsV = expandKnots(stepNums(ka[1]), stepNums(ka[3]));
        } else if (surf.type === 'B_SPLINE_SURFACE_WITH_KNOTS') {
          knotsU = expandKnots(stepNums(surf.args[7]), stepNums(surf.args[9]));
          knotsV = expandKnots(stepNums(surf.args[8]), stepNums(surf.args[10]));
        }
        let weights = null;
        if (surf.subs?.has('RATIONAL_B_SPLINE_SURFACE')) {
          weights = stepNestedList(surf.subs.get('RATIONAL_B_SPLINE_SURFACE')[0]).map(stepNums);
        }
        const nU = ctrlGrid.length, nV = ctrlGrid[0].length;
        const gridVU = Array.from({ length: nV }, (_, v) => Array.from({ length: nU }, (__, u) => ctrlGrid[u][v]));
        const weightsVU = weights && weights.length === nU ? Array.from({ length: nV }, (_, v) => Array.from({ length: nU }, (__, u) => weights[u]?.[v] ?? 1)) : null;
        const stepsU = degU <= 1 && nU <= 2 ? 1 : Math.min(20, Math.max(12, nU * 4));
        const stepsV = degV <= 1 && nV <= 2 ? 1 : Math.min(20, Math.max(12, nV * 4));
        const evaluated = evalNurbsSurface(gridVU, degU, degV, knotsU, knotsV, weightsVU, stepsU, stepsV);
        if (!evaluated) return false;
        if (!sameSense) evaluated.reverse();
        emitGridTriangles(evaluated, pIdx, faceIdx, triList, triFacesList);
        cadFaces[faceIdx] = { kind: 'nurbs', exact: true, part: pIdx };
        return true;
      }

      return false;
    };

    const addFaceToPart = (faceId, partIdx) => {
      if (seenFaces.has(faceId)) return;
      seenFaces.add(faceId);
      const face = entities.get(faceId);
      if (!face || face.type !== 'ADVANCED_FACE') return;
      const loops = sampleFaceLoops(face);
      const surf = entities.get(stepRef(face.args[2]));
      const sameSense = String(face.args[3] || '.T.').toUpperCase() !== '.F.';
      for (const l of loops) {
        for (const { ecId, pts } of l.loopEdges) {
          const key = `${partIdx}:${ecId}`;
          let rec = stepEdgeFaces.get(key);
          if (!rec) { rec = { part: partIdx, pts, faces: [] }; stepEdgeFaces.set(key, rec); }
          rec.faces.push({ surf, sameSense });
        }
      }
      const faceIdx = cadFaces.length;
      cadFaces.push({ kind: 'plane', exact: true, part: partIdx });

      if (surf && surf.type !== 'PLANE' && tessellateAnalyticSurface(surf, loops, partIdx, faceIdx, sameSense)) return;

      const outer = loops.find((l) => l.isOuter) || loops[0];
      const holes = loops.filter((l) => l !== outer).map((l) => l.ring);
      if (outer && outer.ring.length >= 3) {
        const tris = triangulatePolygon3D(outer.ring, holes);
        const planeFrame = surf?.type === 'PLANE' ? axisFrame(stepRef(surf.args[1])) : null;
        const pNormal = planeFrame
          ? (sameSense ? planeFrame.z : [-planeFrame.z[0], -planeFrame.z[1], -planeFrame.z[2]])
          : (tris[0] ? faceNormal(tris[0][0][0], tris[0][0][1], tris[0][0][2], tris[0][1][0], tris[0][1][1], tris[0][1][2], tris[0][2][0], tris[0][2][1], tris[0][2][2]) : [0, 0, 1]);
        const pOrigin = planeFrame ? planeFrame.origin : outer.ring[0];
        cadFaces[faceIdx] = { kind: 'plane', exact: true, part: partIdx, origin: pOrigin, normal: pNormal };
        for (const [a, b, c] of tris) {
          const tn = faceNormal(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]);
          if (tn[0] * pNormal[0] + tn[1] * pNormal[1] + tn[2] * pNormal[2] < 0) {
            triList.push(a[0], a[1], a[2], c[0], c[1], c[2], b[0], b[1], b[2], partIdx);
          } else {
            triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], partIdx);
          }
          triFacesList.push(faceIdx);
        }
      }
    };

    const resolveStepColor = (entId, depth = 0) => {
      if (!entId || depth > 8) return null;
      const e = entities.get(entId);
      if (!e) return null;
      if (e.type === 'COLOUR_RGB') {
        const r = Number(e.args[1]), g = Number(e.args[2]), b = Number(e.args[3]);
        if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) return rgbHex(r * 255, g * 255, b * 255);
        return null;
      }
      for (const arg of e.args) {
        const single = stepRef(arg);
        if (single) { const col = resolveStepColor(single, depth + 1); if (col) return col; }
        for (const ref of stepRefs(arg)) { const col = resolveStepColor(ref, depth + 1); if (col) return col; }
      }
      return null;
    };
    const itemColors = new Map();
    for (const [, ent] of entities) {
      if (ent.type === 'STYLED_ITEM' || ent.type === 'OVER_RIDING_STYLED_ITEM') {
        const targetId = stepRef(ent.args[2]);
        if (!targetId || itemColors.has(targetId)) continue;
        for (const sRef of stepRefs(ent.args[1])) {
          const col = resolveStepColor(sRef);
          if (col) { itemColors.set(targetId, col); break; }
        }
      }
    }

    const collectShellFaces = (shellId, partIdx) => {
      const sh = entities.get(shellId);
      if (!sh) return;
      for (const fId of stepRefs(sh.args[1])) addFaceToPart(fId, partIdx);
    };

    for (const [id, ent] of entities) {
      if (ent.type === 'MANIFOLD_SOLID_BREP') {
        const label = stepStr(ent.args[0]) || `Solid ${parts.length + 1}`;
        const pIdx = parts.length;
        parts.push({ id: `step-${id}`, name: label, color: itemColors.get(id) || '' });
        collectShellFaces(stepRef(ent.args[1]), pIdx);
      } else if (ent.type === 'SHELL_BASED_SURFACE_MODEL') {
        const label = stepStr(ent.args[0]) || `Surface ${parts.length + 1}`;
        const pIdx = parts.length;
        parts.push({ id: `step-${id}`, name: label, color: itemColors.get(id) || '' });
        for (const shId of stepRefs(ent.args[1])) collectShellFaces(shId, pIdx);
      }
    }

    for (const [id, ent] of entities) {
      if (ent.type === 'ADVANCED_FACE' && !seenFaces.has(id)) {
        const label = stepStr(ent.args[0]) || `Face ${parts.length + 1}`;
        const pIdx = parts.length;
        parts.push({ id: `step-face-${id}`, name: label, color: '' });
        addFaceToPart(id, pIdx);
      }
    }

    for (const rec of stepEdgeFaces.values()) {
      if (rec.faces.length >= 2) {
        const mid = rec.pts.length === 2
          ? [(rec.pts[0][0] + rec.pts[1][0]) * 0.5, (rec.pts[0][1] + rec.pts[1][1]) * 0.5, (rec.pts[0][2] + rec.pts[1][2]) * 0.5]
          : rec.pts[rec.pts.length >> 1];
        const n0 = evalSurfaceNormal(rec.faces[0].surf, rec.faces[0].sameSense, mid);
        const n1 = evalSurfaceNormal(rec.faces[1].surf, rec.faces[1].sameSense, mid);
        if (n0 && n1 && Math.abs(n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2]) > 0.90) continue;
      }
      edges.push({ part: rec.part, points: rec.pts });
    }

    if (!triList.length && !edges.length) {
      const pIdx = 0;
      parts.push({ id: 'step-wire', name: name.replace(/\.[^.]+$/, '') || 'STEP', color: partColor(0) });
      for (const [id, ent] of entities) {
        if (ent.type === 'EDGE_CURVE') {
          const pts = sampleEdgeCurve(id, true);
          if (pts && pts.length >= 2) edges.push({ part: pIdx, points: pts });
        }
      }
    }

    if (parts.length === 1 && triList.length >= 60) {
      const namedFaces = [...entities.entries()].filter(([, e]) => e.type === 'ADVANCED_FACE' && stepStr(e.args[0]));
      if (namedFaces.length > 1) {
        parts.length = 0; triList.length = 0; triFacesList.length = 0; edges.length = 0; cadFaces.length = 0; seenFaces.clear();
        for (const [id, ent] of entities) {
          if (ent.type !== 'ADVANCED_FACE') continue;
          const pIdx = parts.length;
          parts.push({ id: `step-f-${id}`, name: stepStr(ent.args[0]) || `Face ${pIdx + 1}`, color: partColor(pIdx) });
          addFaceToPart(id, pIdx);
        }
      }
    }

    const sourceProgram = detectSourceProgram(extractStepProgramHints(cleanText), { name, format: 'STEP' });
    return finalizeScene({ mode: '3d', format: 'STEP', unit, parts, triList, triFacesList, edges, cadFeatures: { faces: cadFaces, circles: cadCircles }, sourceProgram });
  }

  function igesNum(tok) {
    return Number(String(tok || '').trim().replace(/[dD](?=[+-]?\d)/, 'e'));
  }

  function parseIGES(text, name = 'model.iges') {
    const lines = String(text || '').split(/\r?\n/);
    let gRaw = '';
    const dLines = [];
    const pMap = new Map();

    for (const line of lines) {
      if (line.length < 73) continue;
      const sec = line[72];
      if (sec === 'G') gRaw += line.slice(0, 72);
      else if (sec === 'D') dLines.push(line);
      else if (sec === 'P') {
        const ptr = parseInt(line.slice(64, 72).trim(), 10);
        if (Number.isFinite(ptr)) pMap.set(ptr, (pMap.get(ptr) || '') + line.slice(0, 64));
      }
    }

    let fieldDelim = ',', recordDelim = ';';
    const gTrim = gRaw.trimStart();
    if (gTrim.startsWith('1H')) {
      fieldDelim = gTrim[2] || ',';
      const rest = gTrim.slice(3).replace(new RegExp(`^\\${fieldDelim}?`), '');
      if (rest.startsWith('1H')) recordDelim = rest[2] || ';';
    }
    const gParams = gRaw.split(recordDelim)[0].split(fieldDelim);
    const unitCode = parseInt(gParams[14], 10);
    const unit = ({ 1: 'in', 2: 'mm', 4: 'ft', 6: 'm', 10: 'cm' })[unitCode] || 'mm';

    const entries = new Map();
    for (let i = 0; i + 1 < dLines.length; i += 2) {
      const l1 = dLines[i], l2 = dLines[i + 1];
      const dSeq = parseInt(l1.slice(73, 80).trim(), 10) || (i + 1);
      const type = parseInt(l1.slice(0, 8).trim(), 10);
      const level = parseInt(l1.slice(32, 40).trim(), 10) || 0;
      const matrixPtr = parseInt(l1.slice(48, 56).trim(), 10) || 0;
      const status = l1.slice(64, 72).trim();
      const subordinate = status.length >= 4 ? parseInt(status.slice(2, 4), 10) || 0 : 0;
      const label = l2.slice(56, 64).trim();
      const rawParam = (pMap.get(dSeq) || '').split(recordDelim)[0] || '';
      const params = rawParam.split(fieldDelim).map((s) => s.trim());
      entries.set(dSeq, { dSeq, type, level, matrixPtr, subordinate, label, params });
    }

    const transformPt = (p, matrixPtr, depth = 0) => {
      if (!matrixPtr || !entries.has(matrixPtr) || depth > 8) return p;
      const m = entries.get(matrixPtr);
      if (m.type !== 124 || m.params.length < 13) return p;
      const v = m.params.slice(1, 13).map(igesNum);
      const out = [
        v[0] * p[0] + v[1] * p[1] + v[2] * p[2] + v[3],
        v[4] * p[0] + v[5] * p[1] + v[6] * p[2] + v[7],
        v[8] * p[0] + v[9] * p[1] + v[10] * p[2] + v[11],
      ];
      return m.matrixPtr ? transformPt(out, m.matrixPtr, depth + 1) : out;
    };

    const parts = [];
    const partMap = new Map();
    const getPart = (entry) => {
      const key = entry.label || (entry.level ? `Level ${entry.level}` : name.replace(/\.[^.]+$/, '') || 'IGES');
      if (partMap.has(key)) return partMap.get(key);
      const idx = parts.length;
      parts.push({ id: `iges-${idx + 1}`, name: key, color: '' });
      partMap.set(key, idx);
      return idx;
    };

    const triList = [];
    const triFacesList = [];
    const edges = [];
    const cadFaces = [];
    const cadCircles = [];

    const evalCurve = (entry, extraMat = 0, depth = 0) => {
      if (!entry || depth > 6) return [];
      const nums = entry.params.map(igesNum);
      const xform = (pt) => transformPt(transformPt(pt, entry.matrixPtr), extraMat);
      if (entry.type === 110 && nums.length >= 7) {
        return [[xform([nums[1], nums[2], nums[3]]), xform([nums[4], nums[5], nums[6]])]];
      }
      if (entry.type === 100 && nums.length >= 8) {
        const zt = nums[1], cx = nums[2], cy = nums[3];
        const sx = nums[4], sy = nums[5], ex = nums[6], ey = nums[7];
        const r = Math.hypot(sx - cx, sy - cy);
        if (r > 1e-8) {
          const a0 = Math.atan2(sy - cy, sx - cx);
          const a1 = Math.atan2(ey - cy, ex - cx);
          const closed = Math.hypot(sx - ex, sy - ey) < 1e-5;
          let sweep = closed ? Math.PI * 2 : a1 - a0;
          if (!closed && sweep <= 0) sweep += Math.PI * 2;
          const segs = Math.max(10, Math.min(40, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 32)));
          const pts = [];
          for (let i = 0; i <= segs; i++) {
            const a = a0 + (sweep * i) / segs;
            pts.push(xform([cx + Math.cos(a) * r, cy + Math.sin(a) * r, zt]));
          }
          const c3 = xform([cx, cy, zt]);
          const px = xform([cx + 1, cy, zt]), py = xform([cx, cy + 1, zt]);
          const n = faceNormal(c3[0], c3[1], c3[2], px[0], px[1], px[2], py[0], py[1], py[2]);
          if (Math.abs(sweep) >= Math.PI * 0.45) {
            cadCircles.push({ center: c3, normal: n, radius: r, diameter: r * 2, full: closed, exact: true });
          }
          return [pts];
        }
      }
      if (entry.type === 102 && nums.length >= 3) {
        const n = nums[1] | 0;
        const out = [];
        for (let i = 0; i < n; i++) {
          const sub = entries.get(nums[2 + i] | 0);
          out.push(...evalCurve(sub, entry.matrixPtr || extraMat, depth + 1));
        }
        return out;
      }
      if (entry.type === 106 && nums.length >= 5) {
        const ip = nums[1], n = nums[2];
        const pts = [];
        if (ip === 1) {
          const z = nums[3] || 0;
          for (let i = 0; i < n && 4 + i * 2 + 1 < nums.length; i++) pts.push(xform([nums[4 + i * 2], nums[5 + i * 2], z]));
        } else if (ip === 2) {
          for (let i = 0; i < n && 3 + i * 3 + 2 < nums.length; i++) pts.push(xform([nums[3 + i * 3], nums[4 + i * 3], nums[5 + i * 3]]));
        }
        return pts.length >= 2 ? [pts] : [];
      }
      if (entry.type === 126 && nums.length >= 10) {
        const k = nums[1] | 0, m = nums[2] | 0;
        const knotStart = 7;
        const knotCount = k + m + 2;
        const wStart = knotStart + knotCount;
        const ctrlStart = wStart + (k + 1);
        const knots = nums.slice(knotStart, knotStart + knotCount);
        const weights = nums.slice(wStart, wStart + k + 1);
        const ctrl = [];
        for (let i = 0; i <= k && ctrlStart + i * 3 + 2 < nums.length; i++) {
          ctrl.push(xform([nums[ctrlStart + i * 3], nums[ctrlStart + i * 3 + 1], nums[ctrlStart + i * 3 + 2]]));
        }
        if (ctrl.length >= 2) return [evalNurbsCurve(ctrl, m, knots, weights, Math.min(36, Math.max(12, ctrl.length * 4)))];
      }
      return [];
    };

    const usedAsSubSurface = new Set();
    for (const e of entries.values()) {
      if (e.type === 144 && e.params.length >= 2) usedAsSubSurface.add(igesNum(e.params[1]) | 0);
    }

    const emitSurface = (entry, pIdx, trimCurves = []) => {
      if (!entry) return;
      const nums = entry.params.map(igesNum);

      if (entry.type === 128 && nums.length >= 16) {
        const k1 = nums[1] | 0, k2 = nums[2] | 0, m1 = nums[3] | 0, m2 = nums[4] | 0;
        const nU = k1 + 1, nV = k2 + 1;
        const knots1Start = 10, knots1Len = k1 + m1 + 2;
        const knots2Start = knots1Start + knots1Len, knots2Len = k2 + m2 + 2;
        const wStart = knots2Start + knots2Len;
        const ctrlStart = wStart + nU * nV;
        if (nU >= 2 && nV >= 2 && ctrlStart + nU * nV * 3 <= nums.length) {
          const knotsU = nums.slice(knots1Start, knots1Start + knots1Len);
          const knotsV = nums.slice(knots2Start, knots2Start + knots2Len);
          const grid = [];
          const weights = [];
          for (let v = 0; v < nV; v++) {
            const row = [], wRow = [];
            for (let u = 0; u < nU; u++) {
              const o = ctrlStart + (v * nU + u) * 3;
              row.push(transformPt([nums[o], nums[o + 1], nums[o + 2]], entry.matrixPtr));
              wRow.push(nums[wStart + v * nU + u] || 1);
            }
            grid.push(row);
            weights.push(wRow);
          }
          const evalGrid = evalNurbsSurface(grid, m1, m2, knotsU, knotsV, weights, Math.min(20, Math.max(8, nU * 3)), Math.min(20, Math.max(8, nV * 3)));
          const fIdx = cadFaces.length;
          cadFaces.push({ kind: 'nurbs', exact: true, part: pIdx });
          emitGridTriangles(evalGrid, pIdx, fIdx, triList, triFacesList);
          edges.push({ part: pIdx, points: evalGrid[0] });
          edges.push({ part: pIdx, points: evalGrid[evalGrid.length - 1] });
        }
        return;
      }

      if (entry.type === 120 && nums.length >= 5) {
        const axisEnt = entries.get(nums[1] | 0);
        const genEnt = entries.get(nums[2] | 0);
        const sa = nums[3] || 0, ta = nums[4] || Math.PI * 2;
        const axisSegs = evalCurve(axisEnt);
        const genSegs = evalCurve(genEnt);
        if (axisSegs.length && genSegs.length) {
          const a0 = axisSegs[0][0], a1 = axisSegs[0][axisSegs[0].length - 1];
          const al = Math.hypot(a1[0] - a0[0], a1[1] - a0[1], a1[2] - a0[2]) || 1;
          const ax = [(a1[0] - a0[0]) / al, (a1[1] - a0[1]) / al, (a1[2] - a0[2]) / al];
          const genPts = genSegs.flat();
          const sweep = ta - sa || Math.PI * 2;
          const segs = Math.max(12, Math.min(36, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 32)));
          const rotPt = (p, ang) => {
            const rx = p[0] - a0[0], ry = p[1] - a0[1], rz = p[2] - a0[2];
            const c = Math.cos(ang), s = Math.sin(ang);
            const d = rx * ax[0] + ry * ax[1] + rz * ax[2];
            const cx = ax[1] * rz - ax[2] * ry, cy = ax[2] * rx - ax[0] * rz, cz = ax[0] * ry - ax[1] * rx;
            return transformPt([
              a0[0] + rx * c + cx * s + ax[0] * d * (1 - c),
              a0[1] + ry * c + cy * s + ax[1] * d * (1 - c),
              a0[2] + rz * c + cz * s + ax[2] * d * (1 - c),
            ], entry.matrixPtr);
          };
          const grid = [];
          for (let i = 0; i <= segs; i++) {
            const ang = sa + (sweep * i) / segs;
            grid.push(genPts.map((p) => rotPt(p, ang)));
          }
          const radii = genPts.map((p) => {
            const rx = p[0] - a0[0], ry = p[1] - a0[1], rz = p[2] - a0[2];
            const d = rx * ax[0] + ry * ax[1] + rz * ax[2];
            return Math.hypot(rx - ax[0] * d, ry - ax[1] * d, rz - ax[2] * d);
          });
          const rMin = Math.min(...radii), rMax = Math.max(...radii);
          const fIdx = cadFaces.length;
          if (rMax > 1e-5 && (rMax - rMin) / rMax < 0.02) {
            cadFaces.push({ kind: 'cylinder', exact: true, part: pIdx, axisOrigin: a0, axisDir: ax, radius: (rMin + rMax) * 0.5, diameter: rMin + rMax });
          } else {
            cadFaces.push({ kind: 'nurbs', exact: true, part: pIdx });
          }
          emitGridTriangles(grid, pIdx, fIdx, triList, triFacesList);
        }
        return;
      }

      if (entry.type === 122 && nums.length >= 5) {
        const dirEnt = entries.get(nums[1] | 0);
        const segs = evalCurve(dirEnt);
        if (segs.length) {
          const pts0 = segs.flat();
          const lx = nums[2] - pts0[0][0], ly = nums[3] - pts0[0][1], lz = nums[4] - pts0[0][2];
          const pts1 = pts0.map((p) => transformPt([p[0] + lx, p[1] + ly, p[2] + lz], entry.matrixPtr));
          const ptsA = pts0.map((p) => transformPt(p, entry.matrixPtr));
          const fIdx = cadFaces.length;
          cadFaces.push({ kind: 'nurbs', exact: true, part: pIdx });
          emitGridTriangles([ptsA, pts1], pIdx, fIdx, triList, triFacesList);
        }
        return;
      }

      if (entry.type === 118 && nums.length >= 3) {
        const c1 = evalCurve(entries.get(nums[1] | 0)).flat();
        const c2 = evalCurve(entries.get(nums[2] | 0)).flat();
        if (c1.length >= 2 && c2.length >= 2) {
          const n = Math.max(c1.length, c2.length);
          const resample = (arr) => Array.from({ length: n }, (_, i) => arr[Math.min(arr.length - 1, Math.round((i * (arr.length - 1)) / (n - 1)))]);
          const fIdx = cadFaces.length;
          cadFaces.push({ kind: 'nurbs', exact: true, part: pIdx });
          emitGridTriangles([resample(c1), resample(c2)], pIdx, fIdx, triList, triFacesList);
        }
        return;
      }

      if (entry.type === 108 && nums.length >= 5) {
        const bPtr = nums[5] | 0;
        const loops = trimCurves.length ? trimCurves : (bPtr ? [evalCurve(entries.get(bPtr)).flat()] : []);
        const outer = loops[0];
        if (outer && outer.length >= 3) {
          const holes = loops.slice(1).filter((h) => h.length >= 3);
          const tris = triangulatePolygon3D(outer, holes);
          const nl = Math.hypot(nums[1], nums[2], nums[3]) || 1;
          const fIdx = cadFaces.length;
          cadFaces.push({ kind: 'plane', exact: true, part: pIdx, origin: outer[0], normal: [nums[1] / nl, nums[2] / nl, nums[3] / nl] });
          for (const [a, b, c] of tris) {
            triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], pIdx);
            triFacesList.push(fIdx);
          }
        }
      }
    };

    for (const entry of entries.values()) {
      const nums = entry.params.map(igesNum);
      if (entry.type === 144 && nums.length >= 5) {
        const pIdx = getPart(entry);
        const surf = entries.get(nums[1] | 0);
        const nInner = nums[3] | 0;
        const outer142 = entries.get(nums[4] | 0);
        const trimRings = [];
        const read142 = (e142) => {
          if (!e142 || e142.type !== 142) return;
          const p3 = igesNum(e142.params[4]) | 0;
          const segs = evalCurve(entries.get(p3));
          for (const s of segs) edges.push({ part: pIdx, points: s });
          const ring = segs.flat();
          if (ring.length >= 3) trimRings.push(ring);
        };
        read142(outer142);
        for (let k = 0; k < nInner; k++) read142(entries.get(nums[5 + k] | 0));
        emitSurface(surf, pIdx, trimRings);
      } else if ((entry.type === 128 || entry.type === 120 || entry.type === 122 || entry.type === 118 || entry.type === 108) && !usedAsSubSurface.has(entry.dSeq)) {
        emitSurface(entry, getPart(entry));
      } else if ((entry.type === 110 || entry.type === 100 || entry.type === 106 || entry.type === 126) && entry.subordinate !== 1) {
        const pIdx = getPart(entry);
        for (const pts of evalCurve(entry)) edges.push({ part: pIdx, points: pts });
      }
    }

    const sourceProgram = detectSourceProgram(extractIgesProgramHints(text), { name, format: 'IGES' });
    return finalizeScene({ mode: '3d', format: 'IGES', unit, parts, triList, triFacesList, edges, cadFeatures: { faces: cadFaces, circles: cadCircles }, sourceProgram });
  }

  const DXF_INSUNITS = {
    1: 'in', 2: 'ft', 3: 'mi', 4: 'mm', 5: 'cm', 6: 'm', 7: 'km', 8: 'µin', 9: 'mil', 10: 'yd', 14: 'dm',
  };

  function sampleBulge(p1, p2, bulge) {
    if (!bulge || Math.abs(bulge) < 1e-6) return [p1, p2];
    const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
    const chord = Math.hypot(dx, dy);
    if (chord < 1e-8) return [p1, p2];
    const theta = 4 * Math.atan(bulge);
    const radius = chord / (2 * Math.sin(Math.abs(theta) / 2));
    const midX = (p1[0] + p2[0]) / 2, midY = (p1[1] + p2[1]) / 2;
    const h = Math.sqrt(Math.max(0, radius * radius - (chord / 2) ** 2));
    const sign = bulge > 0 ? 1 : -1;
    const perpX = (-dy / chord) * sign, perpY = (dx / chord) * sign;
    const cx = midX + perpX * (Math.abs(theta) > Math.PI ? -h : h);
    const cy = midY + perpY * (Math.abs(theta) > Math.PI ? -h : h);
    const a0 = Math.atan2(p1[1] - cy, p1[0] - cx);
    const segs = Math.max(6, Math.min(48, Math.ceil((Math.abs(theta) / (Math.PI * 2)) * 48)));
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = a0 + (theta * i) / segs;
      pts.push([cx + Math.cos(a) * radius, cy + Math.sin(a) * radius, p1[2] || 0]);
    }
    return pts;
  }

  function makeOcsTransform(nx, ny, nz) {
    if (!Number.isFinite(nx) || !Number.isFinite(ny) || !Number.isFinite(nz)) return null;
    if (Math.abs(nx) < 1e-6 && Math.abs(ny) < 1e-6) {
      if (nz >= 0) return null;
      return (p) => [-p[0], p[1], -(p[2] || 0)];
    }
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-9) return null;
    const zx = nx / len, zy = ny / len, zz = nz / len;
    const useY = Math.abs(zx) < 1 / 64 && Math.abs(zy) < 1 / 64;
    let ax = useY ? zz : -zy;
    let ay = useY ? 0 : zx;
    let az = useY ? -zx : 0;
    const aLen = Math.hypot(ax, ay, az) || 1;
    ax /= aLen; ay /= aLen; az /= aLen;
    const bx = zy * az - zz * ay;
    const by = zz * ax - zx * az;
    const bz = zx * ay - zy * ax;
    return (p) => {
      const x = p[0], y = p[1], z = p[2] || 0;
      return [x * ax + y * bx + z * zx, x * ay + y * by + z * zy, x * az + y * bz + z * zz];
    };
  }

  function makeInsertMatrix({ tx = 0, ty = 0, tz = 0, sx = 1, sy = 1, sz = 1, rot = 0, bx = 0, by = 0, bz = 0 }) {
    const c = Math.cos(rot), s = Math.sin(rot);
    const m00 = c * sx, m01 = -s * sy, m02 = 0;
    const m10 = s * sx, m11 = c * sy, m12 = 0;
    const m20 = 0, m21 = 0, m22 = sz;
    return [
      m00, m01, m02, tx - (m00 * bx + m01 * by),
      m10, m11, m12, ty - (m10 * bx + m11 * by),
      m20, m21, m22, tz - m22 * bz,
    ];
  }

  function mulMat34(a, b) {
    return [
      a[0] * b[0] + a[1] * b[4] + a[2] * b[8], a[0] * b[1] + a[1] * b[5] + a[2] * b[9], a[0] * b[2] + a[1] * b[6] + a[2] * b[10], a[0] * b[3] + a[1] * b[7] + a[2] * b[11] + a[3],
      a[4] * b[0] + a[5] * b[4] + a[6] * b[8], a[4] * b[1] + a[5] * b[5] + a[6] * b[9], a[4] * b[2] + a[5] * b[6] + a[6] * b[10], a[4] * b[3] + a[5] * b[7] + a[6] * b[11] + a[7],
      a[8] * b[0] + a[9] * b[4] + a[10] * b[8], a[8] * b[1] + a[9] * b[5] + a[10] * b[9], a[8] * b[2] + a[9] * b[6] + a[10] * b[10], a[8] * b[3] + a[9] * b[7] + a[10] * b[11] + a[11],
    ];
  }

  function applyMat34(m, pt) {
    const x = pt[0], y = pt[1], z = pt[2] || 0;
    return [
      m[0] * x + m[1] * y + m[2] * z + m[3],
      m[4] * x + m[5] * y + m[6] * z + m[7],
      m[8] * x + m[9] * y + m[10] * z + m[11],
    ];
  }

  function cleanDxfText(raw) {
    return String(raw || '')
      .replace(/\\P/gi, '\n')
      .replace(/\\~/g, ' ')
      .replace(/\\S([^;^#/~]+)[\^#/~]([^;]*);/g, '$1/$2')
      .replace(/\{\\[^{};]*;/g, '')
      .replace(/\\[A-Za-z][^;]*;/g, '')
      .replace(/\\[LlOoKk]/g, '')
      .replace(/[{}]/g, '')
      .replace(/%%[dD]/g, '°')
      .replace(/%%[cC]/g, 'Ø')
      .replace(/%%[pP]/g, '±')
      .replace(/%%[uUoO]/g, '')
      .replace(/%%%/g, '%')
      .replace(/\r/g, '')
      .trim();
  }

  function classifyDxfLineType(name, ltypeDefs) {
    const key = String(name || '').trim().toUpperCase();
    if (!key || key === 'CONTINUOUS' || key === 'BYLAYER' || key === 'BYBLOCK') return '';
    const pattern = ltypeDefs.get(key);
    if (pattern && pattern.length >= 2) return pattern;
    if (/CENTER|AXIS/.test(key)) return 'center';
    if (/PHANTOM/.test(key)) return 'phantom';
    if (/DASHDOT|DIVIDE|BORDER/.test(key)) return 'dashdot';
    if (/DOT/.test(key)) return 'dot';
    if (/DASH|HIDDEN|ISO02|ISO03/.test(key)) return 'dashed';
    return '';
  }

  function parseDXF(text, name = 'drawing.dxf') {
    const rawLines = String(text || '').split(/\r?\n/);
    const pairs = [];
    for (let i = 0; i + 1 < rawLines.length; i += 2) {
      const code = parseInt(rawLines[i].trim(), 10);
      if (Number.isFinite(code)) {
        const rawVal = rawLines[i + 1];
        pairs.push([code, code === 1 || code === 3 ? rawVal.replace(/\r$/, '') : rawVal.trim()]);
      }
    }

    let unit = 'mm';
    const layerDefs = new Map();
    const ltypeDefs = new Map();
    const parts = [];
    const partMap = new Map();
    const getLayerPart = (layerName, aci, trueColor) => {
      const key = (layerName || '0').trim() || '0';
      if (partMap.has(key)) return partMap.get(key);
      const idx = parts.length;
      const def = layerDefs.get(key);
      const color = def?.trueColor
        || (def?.aci ? resolveAciColor(def.aci) : null)
        || trueColor
        || (aci && aci !== 256 ? resolveAciColor(aci) : null)
        || partColor(idx);
      parts.push({ id: `layer-${idx + 1}`, name: key, color, hidden: Boolean(def?.hidden) });
      partMap.set(key, idx);
      return idx;
    };

    const blocks = new Map();
    const edges = [];
    const fills = [];
    const points = [];
    const triList = [];
    const texts = [];
    const cadCircles = [];

    const readEntity = (startIdx) => {
      const type = pairs[startIdx][1].toUpperCase();
      const codes = [];
      let i = startIdx + 1;
      while (i < pairs.length && pairs[i][0] !== 0) { codes.push(pairs[i]); i += 1; }
      return { type, codes, next: i };
    };

    const getOne = (codes, code, def = null) => {
      const hit = codes.find((c) => c[0] === code);
      return hit ? hit[1] : def;
    };

    const readPolyline = (startIdx) => {
      const head = readEntity(startIdx);
      const verts = [];
      let j = head.next;
      while (j < pairs.length) {
        const sub = readEntity(j);
        j = sub.next;
        if (sub.type === 'SEQEND') break;
        if (sub.type === 'VERTEX') {
          verts.push({
            x: Number(getOne(sub.codes, 10, 0)) || 0,
            y: Number(getOne(sub.codes, 20, 0)) || 0,
            z: Number(getOne(sub.codes, 30, 0)) || 0,
            b: Number(getOne(sub.codes, 42, 0)) || 0,
          });
        }
      }
      return { type: 'POLYLINE_RESOLVED', codes: head.codes, verts, next: j };
    };

    const sampleEllipse = (cx, cy, cz, mx, my, mz, ratio, a0, a1, extr) => {
      const aSpan = a1 <= a0 ? a1 + Math.PI * 2 - a0 : a1 - a0;
      const segs = Math.max(16, Math.min(64, Math.ceil((aSpan / (Math.PI * 2)) * 64)));
      let ex = 0, ey = 0, ez = 1;
      if (extr) {
        const el = Math.hypot(extr[0], extr[1], extr[2]);
        if (el > 1e-9) { ex = extr[0] / el; ey = extr[1] / el; ez = extr[2] / el; }
      }
      const minX = (ey * mz - ez * my) * ratio;
      const minY = (ez * mx - ex * mz) * ratio;
      const minZ = (ex * my - ey * mx) * ratio;
      const pts = [];
      for (let k = 0; k <= segs; k++) {
        const a = a0 + (aSpan * k) / segs;
        const ca = Math.cos(a), sa = Math.sin(a);
        pts.push([cx + mx * ca + minX * sa, cy + my * ca + minY * sa, cz + mz * ca + minZ * sa]);
      }
      return pts;
    };

    const parseHatchLoops = (codes, zElev, toPt) => {
      const rings = [];
      let k = 0;
      while (k < codes.length && codes[k][0] !== 91) k += 1;
      if (k >= codes.length) return rings;
      const loopCount = Math.min(256, Math.max(0, Number(codes[k][1]) | 0));
      k += 1;
      for (let l = 0; l < loopCount && k < codes.length; l++) {
        while (k < codes.length && codes[k][0] !== 92) k += 1;
        if (k >= codes.length) break;
        const pathType = Number(codes[k][1]) | 0;
        k += 1;
        const ring = [];
        if ((pathType & 2) !== 0) {
          let isClosed = true;
          let vCount = 0;
          while (k < codes.length && codes[k][0] !== 93) {
            if (codes[k][0] === 73) isClosed = Number(codes[k][1]) !== 0;
            k += 1;
          }
          if (k < codes.length && codes[k][0] === 93) { vCount = Math.min(4096, Math.max(0, Number(codes[k][1]) | 0)); k += 1; }
          const verts = [];
          while (k < codes.length && verts.length < vCount) {
            if (codes[k][0] === 10) {
              const v = { x: Number(codes[k][1]) || 0, y: 0, b: 0 };
              k += 1;
              while (k < codes.length && (codes[k][0] === 20 || codes[k][0] === 42)) {
                if (codes[k][0] === 20) v.y = Number(codes[k][1]) || 0;
                else if (codes[k][0] === 42) v.b = Number(codes[k][1]) || 0;
                k += 1;
              }
              verts.push(v);
            } else if (codes[k][0] === 97 || codes[k][0] === 92 || codes[k][0] === 75) break;
            else k += 1;
          }
          if (verts.length >= 2) {
            const segCount = isClosed ? verts.length : verts.length - 1;
            for (let vi = 0; vi < segCount; vi++) {
              const v1 = verts[vi], v2 = verts[(vi + 1) % verts.length];
              const seg = sampleBulge([v1.x, v1.y, zElev], [v2.x, v2.y, zElev], v1.b).map(toPt);
              if (!ring.length) ring.push(...seg);
              else ring.push(...seg.slice(1));
            }
          }
        } else {
          while (k < codes.length && codes[k][0] !== 93) k += 1;
          if (k >= codes.length) break;
          const edgeCount = Math.min(2048, Math.max(0, Number(codes[k][1]) | 0));
          k += 1;
          for (let e = 0; e < edgeCount && k < codes.length; e++) {
            while (k < codes.length && codes[k][0] !== 72 && codes[k][0] !== 97 && codes[k][0] !== 92) k += 1;
            if (k >= codes.length || codes[k][0] !== 72) break;
            const eType = Number(codes[k][1]) | 0;
            k += 1;
            const eStart = k;
            while (k < codes.length && codes[k][0] !== 72 && codes[k][0] !== 97 && codes[k][0] !== 92 && codes[k][0] !== 75) k += 1;
            const ec = codes.slice(eStart, k);
            let seg = null;
            if (eType === 1) {
              seg = [
                toPt([Number(getOne(ec, 10, 0)) || 0, Number(getOne(ec, 20, 0)) || 0, zElev]),
                toPt([Number(getOne(ec, 11, 0)) || 0, Number(getOne(ec, 21, 0)) || 0, zElev]),
              ];
            } else if (eType === 2) {
              const cx = Number(getOne(ec, 10, 0)) || 0, cy = Number(getOne(ec, 20, 0)) || 0;
              const r = Number(getOne(ec, 40, 0)) || 0;
              const a0 = ((Number(getOne(ec, 50, 0)) || 0) * Math.PI) / 180;
              let a1 = ((Number(getOne(ec, 51, 360)) || 360) * Math.PI) / 180;
              const ccw = Number(getOne(ec, 73, 1)) !== 0;
              if (r > 0) {
                if (a1 <= a0) a1 += Math.PI * 2;
                const segs = Math.max(8, Math.min(48, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 48)));
                seg = [];
                for (let s = 0; s <= segs; s++) {
                  const t = ccw ? a0 + ((a1 - a0) * s) / segs : a1 - ((a1 - a0) * s) / segs;
                  seg.push(toPt([cx + Math.cos(t) * r, cy + Math.sin(t) * r, zElev]));
                }
              }
            } else if (eType === 3) {
              const cx = Number(getOne(ec, 10, 0)) || 0, cy = Number(getOne(ec, 20, 0)) || 0;
              const mx = Number(getOne(ec, 11, 1)) || 0, my = Number(getOne(ec, 21, 0)) || 0;
              const ratio = Number(getOne(ec, 40, 1)) || 1;
              const a0 = ((Number(getOne(ec, 50, 0)) || 0) * Math.PI) / 180;
              const a1 = ((Number(getOne(ec, 51, 360)) || 360) * Math.PI) / 180;
              const ccw = Number(getOne(ec, 73, 1)) !== 0;
              const pts = sampleEllipse(cx, cy, zElev, mx, my, 0, ratio, a0, a1, null).map(toPt);
              seg = ccw ? pts : pts.reverse();
            } else if (eType === 4) {
              const deg = Number(getOne(ec, 94, 3)) || 3;
              const knots = [], ctrl = [], weights = [];
              let cur = null;
              for (const [c, v] of ec) {
                if (c === 40) knots.push(Number(v) || 0);
                else if (c === 10) { cur = [Number(v) || 0, 0, zElev]; ctrl.push(cur); }
                else if (c === 20 && cur) cur[1] = Number(v) || 0;
                else if (c === 42) weights.push(Number(v) || 1);
              }
              if (ctrl.length >= 2) {
                const evaluated = evalNurbsCurve(ctrl, deg, knots.length ? knots : null, weights.length === ctrl.length ? weights : null, Math.max(16, ctrl.length * 6));
                seg = evaluated.map(toPt);
              }
            }
            if (seg && seg.length >= 2) {
              if (!ring.length) ring.push(...seg);
              else {
                const last = ring[ring.length - 1];
                const d = Math.hypot(last[0] - seg[0][0], last[1] - seg[0][1]);
                ring.push(...(d < 1e-4 ? seg.slice(1) : seg));
              }
            }
          }
        }
        if (ring.length >= 3) rings.push(ring);
        if (k < codes.length && codes[k][0] === 97) {
          const nSrc = Math.max(0, Number(codes[k][1]) | 0);
          k += 1;
          let skipped = 0;
          while (k < codes.length && skipped < nSrc && codes[k][0] === 330) { k += 1; skipped += 1; }
        }
      }
      return rings;
    };

    const emitEntity = (ent, ctx = null, depth = 0) => {
      const mat = ctx?.mat || null;
      const xform = (pt) => (mat ? applyMat34(mat, pt) : pt);

      const rawLayer = getOne(ent.codes, 8, '0') || '0';
      const layer = rawLayer === '0' && ctx?.layer ? ctx.layer : rawLayer;
      const rawAci = getOne(ent.codes, 62, null);
      const aci = rawAci == null ? 256 : (Number(rawAci) | 0);
      const rawTrueColor = getOne(ent.codes, 420, null);
      const trueCol = rawTrueColor != null ? resolveTrueColor(rawTrueColor) : null;
      const pIdx = getLayerPart(layer, aci === 0 ? 256 : aci, trueCol);
      let color = parts[pIdx].color;
      if (trueCol) color = trueCol;
      else if (aci === 0 && ctx?.color) color = ctx.color;
      else if (aci !== 0 && aci !== 256) color = resolveAciColor(aci) || color;

      const rawLt = getOne(ent.codes, 6, '');
      const lDef = layerDefs.get(layer);
      const ltName = rawLt.toUpperCase() === 'BYBLOCK'
        ? (ctx?.lineTypeName || '')
        : (rawLt && rawLt.toUpperCase() !== 'BYLAYER' ? rawLt : (lDef?.lineType || ''));
      const lineType = classifyDxfLineType(ltName, ltypeDefs);

      const extr = (getOne(ent.codes, 210, null) != null || getOne(ent.codes, 220, null) != null || getOne(ent.codes, 230, null) != null)
        ? [Number(getOne(ent.codes, 210, 0)) || 0, Number(getOne(ent.codes, 220, 0)) || 0, Number(getOne(ent.codes, 230, 1))]
        : null;
      const ocs = extr ? makeOcsTransform(extr[0], extr[1], extr[2]) : null;
      const toWcs = (pt) => xform(ocs ? ocs(pt) : pt);

      const matScale = mat ? Math.sqrt(Math.abs(mat[0] * mat[5] - mat[1] * mat[4])) || 1 : 1;

      if (ent.type === 'LINE') {
        const a = xform([Number(getOne(ent.codes, 10, 0)) || 0, Number(getOne(ent.codes, 20, 0)) || 0, Number(getOne(ent.codes, 30, 0)) || 0]);
        const b = xform([Number(getOne(ent.codes, 11, 0)) || 0, Number(getOne(ent.codes, 21, 0)) || 0, Number(getOne(ent.codes, 31, 0)) || 0]);
        edges.push({ part: pIdx, color, lineType, points: [a, b] });
      } else if (ent.type === 'LWPOLYLINE') {
        const verts = [];
        let cur = null;
        const closed = (Number(getOne(ent.codes, 70, 0)) & 1) === 1;
        const z = Number(getOne(ent.codes, 38, 0)) || 0;
        const constWidth = Number(getOne(ent.codes, 43, 0)) || 0;
        let maxVertWidth = 0;
        for (const [c, v] of ent.codes) {
          if (c === 10) { cur = { x: Number(v) || 0, y: 0, b: 0 }; verts.push(cur); }
          else if (c === 20 && cur) cur.y = Number(v) || 0;
          else if (c === 42 && cur) cur.b = Number(v) || 0;
          else if ((c === 40 || c === 41) && Number(v) > maxVertWidth) maxVertWidth = Number(v);
        }
        if (verts.length >= 2) {
          const pts = [];
          const count = closed ? verts.length : verts.length - 1;
          for (let k = 0; k < count; k++) {
            const v1 = verts[k], v2 = verts[(k + 1) % verts.length];
            const seg = sampleBulge([v1.x, v1.y, z], [v2.x, v2.y, z], v1.b).map(toWcs);
            if (!pts.length) pts.push(...seg);
            else pts.push(...seg.slice(1));
          }
          const width = (constWidth || maxVertWidth) * matScale;
          edges.push({ part: pIdx, color, lineType, width, closed, points: pts });
        }
      } else if (ent.type === 'POLYLINE_RESOLVED') {
        const flags = Number(getOne(ent.codes, 70, 0)) | 0;
        const closed = (flags & 1) === 1;
        const is3dPoly = (flags & 8) !== 0;
        const verts = ent.verts || [];
        if (verts.length >= 2) {
          const pts = [];
          const count = closed ? verts.length : verts.length - 1;
          const mapPt = is3dPoly ? xform : toWcs;
          for (let k = 0; k < count; k++) {
            const v1 = verts[k], v2 = verts[(k + 1) % verts.length];
            const seg = is3dPoly
              ? [[v1.x, v1.y, v1.z], [v2.x, v2.y, v2.z]].map(mapPt)
              : sampleBulge([v1.x, v1.y, v1.z], [v2.x, v2.y, v2.z], v1.b).map(mapPt);
            if (!pts.length) pts.push(...seg);
            else pts.push(...seg.slice(1));
          }
          const width = (Number(getOne(ent.codes, 40, 0)) || 0) * matScale;
          edges.push({ part: pIdx, color, lineType, width, closed, points: pts });
        }
      } else if (ent.type === 'CIRCLE' || ent.type === 'ARC') {
        const cx = Number(getOne(ent.codes, 10, 0)) || 0, cy = Number(getOne(ent.codes, 20, 0)) || 0, cz = Number(getOne(ent.codes, 30, 0)) || 0;
        const r = Number(getOne(ent.codes, 40, 0)) || 0;
        if (r > 0) {
          const isArc = ent.type === 'ARC';
          const a0 = isArc ? ((Number(getOne(ent.codes, 50, 0)) || 0) * Math.PI) / 180 : 0;
          let a1 = isArc ? ((Number(getOne(ent.codes, 51, 360)) || 360) * Math.PI) / 180 : Math.PI * 2;
          if (isArc && a1 <= a0) a1 += Math.PI * 2;
          const segs = Math.max(12, Math.min(64, Math.ceil(((a1 - a0) / (Math.PI * 2)) * 64)));
          const pts = [];
          for (let k = 0; k <= segs; k++) {
            const a = a0 + ((a1 - a0) * k) / segs;
            pts.push(toWcs([cx + Math.cos(a) * r, cy + Math.sin(a) * r, cz]));
          }
          edges.push({ part: pIdx, color, lineType, closed: !isArc, points: pts });
          if (!isArc) {
            const wc = toWcs([cx, cy, cz]);
            const wr = r * matScale;
            cadCircles.push({ center: wc, normal: [0, 0, 1], radius: wr, diameter: wr * 2, part: pIdx });
          }
        }
      } else if (ent.type === 'ELLIPSE') {
        const cx = Number(getOne(ent.codes, 10, 0)) || 0, cy = Number(getOne(ent.codes, 20, 0)) || 0, cz = Number(getOne(ent.codes, 30, 0)) || 0;
        const mx = Number(getOne(ent.codes, 11, 1)) || 0, my = Number(getOne(ent.codes, 21, 0)) || 0, mz = Number(getOne(ent.codes, 31, 0)) || 0;
        const ratio = Number(getOne(ent.codes, 40, 1)) || 1;
        const a0 = Number(getOne(ent.codes, 41, 0)) || 0;
        const a1 = Number(getOne(ent.codes, 42, Math.PI * 2)) || Math.PI * 2;
        const pts = sampleEllipse(cx, cy, cz, mx, my, mz, ratio, a0, a1, extr).map(xform);
        edges.push({ part: pIdx, color, lineType, closed: Math.abs(a1 - a0) >= Math.PI * 2 - 1e-4, points: pts });
      } else if (ent.type === 'SPLINE') {
        const flags = Number(getOne(ent.codes, 70, 0)) | 0;
        const degree = Number(getOne(ent.codes, 71, 3)) || 3;
        const closed = (flags & 1) === 1;
        const knots = [];
        const ctrl = [];
        const weights = [];
        const fit = [];
        let curCtrl = null;
        let curFit = null;
        for (const [c, v] of ent.codes) {
          if (c === 40) knots.push(Number(v) || 0);
          else if (c === 41) weights.push(Number(v) || 1);
          else if (c === 10) { curCtrl = [Number(v) || 0, 0, 0]; ctrl.push(curCtrl); curFit = null; }
          else if (c === 20 && curCtrl) curCtrl[1] = Number(v) || 0;
          else if (c === 30 && curCtrl) curCtrl[2] = Number(v) || 0;
          else if (c === 11) { curFit = [Number(v) || 0, 0, 0]; fit.push(curFit); curCtrl = null; }
          else if (c === 21 && curFit) curFit[1] = Number(v) || 0;
          else if (c === 31 && curFit) curFit[2] = Number(v) || 0;
        }
        let sampled = null;
        if (ctrl.length >= 2) {
          const segs = Math.max(24, Math.min(128, ctrl.length * 8));
          sampled = evalNurbsCurve(ctrl, degree, knots.length >= ctrl.length + degree + 1 ? knots : null, weights.length === ctrl.length ? weights : null, segs);
        } else if (fit.length >= 2) {
          sampled = fit;
        }
        if (sampled && sampled.length >= 2) {
          const pts = sampled.map(xform);
          if (closed && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) > 1e-6) pts.push(pts[0]);
          edges.push({ part: pIdx, color, lineType, closed, points: pts });
        }
      } else if (ent.type === 'SOLID' || ent.type === 'TRACE') {
        const ra = [Number(getOne(ent.codes, 10, 0)) || 0, Number(getOne(ent.codes, 20, 0)) || 0, Number(getOne(ent.codes, 30, 0)) || 0];
        const rb = [Number(getOne(ent.codes, 11, 0)) || 0, Number(getOne(ent.codes, 21, 0)) || 0, Number(getOne(ent.codes, 31, 0)) || 0];
        const rc = [Number(getOne(ent.codes, 12, 0)) || 0, Number(getOne(ent.codes, 22, 0)) || 0, Number(getOne(ent.codes, 32, 0)) || 0];
        const hasD = getOne(ent.codes, 13, null) != null || getOne(ent.codes, 23, null) != null;
        const rd = hasD
          ? [Number(getOne(ent.codes, 13, rc[0])) || 0, Number(getOne(ent.codes, 23, rc[1])) || 0, Number(getOne(ent.codes, 33, rc[2])) || 0]
          : rc;
        const a = toWcs(ra), b = toWcs(rb), c = toWcs(rc), d = toWcs(rd);
        const isQuad = Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2]) > 1e-7;
        const ring = isQuad ? [a, b, d, c] : [a, b, c];
        const zMin = Math.min(a[2], b[2], c[2], d[2]), zMax = Math.max(a[2], b[2], c[2], d[2]);
        if (zMax - zMin > 1e-4) {
          triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], pIdx);
          if (isQuad) triList.push(b[0], b[1], b[2], d[0], d[1], d[2], c[0], c[1], c[2], pIdx);
          edges.push({ part: pIdx, color, closed: true, points: [...ring, ring[0]] });
        } else {
          fills.push({ part: pIdx, color, rings: [ring], opacity: 0.9 });
        }
      } else if (ent.type === '3DFACE') {
        const ra = [Number(getOne(ent.codes, 10, 0)) || 0, Number(getOne(ent.codes, 20, 0)) || 0, Number(getOne(ent.codes, 30, 0)) || 0];
        const rb = [Number(getOne(ent.codes, 11, 0)) || 0, Number(getOne(ent.codes, 21, 0)) || 0, Number(getOne(ent.codes, 31, 0)) || 0];
        const rc = [Number(getOne(ent.codes, 12, 0)) || 0, Number(getOne(ent.codes, 22, 0)) || 0, Number(getOne(ent.codes, 32, 0)) || 0];
        const hasD = getOne(ent.codes, 13, null) != null || getOne(ent.codes, 23, null) != null || getOne(ent.codes, 33, null) != null;
        const rd = hasD
          ? [Number(getOne(ent.codes, 13, rc[0])) || 0, Number(getOne(ent.codes, 23, rc[1])) || 0, Number(getOne(ent.codes, 33, rc[2])) || 0]
          : rc;
        const a = xform(ra), b = xform(rb), c = xform(rc), d = xform(rd);
        const isQuad = Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2]) > 1e-7;
        triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], pIdx);
        if (isQuad) triList.push(a[0], a[1], a[2], c[0], c[1], c[2], d[0], d[1], d[2], pIdx);
        edges.push({ part: pIdx, color, closed: true, points: isQuad ? [a, b, c, d, a] : [a, b, c, a] });
      } else if (ent.type === 'HATCH') {
        const zElev = Number(getOne(ent.codes, 30, 0)) || 0;
        const isSolid = Number(getOne(ent.codes, 70, 0)) === 1;
        const rings = parseHatchLoops(ent.codes, zElev, toWcs);
        if (rings.length) {
          fills.push({ part: pIdx, color, rings, opacity: isSolid ? 0.34 : 0.16 });
        }
      } else if (ent.type === 'POINT') {
        const p = xform([Number(getOne(ent.codes, 10, 0)) || 0, Number(getOne(ent.codes, 20, 0)) || 0, Number(getOne(ent.codes, 30, 0)) || 0]);
        points.push({ part: pIdx, color, x: p[0], y: p[1], z: p[2] });
      } else if (ent.type === 'TEXT' || ent.type === 'MTEXT' || ent.type === 'ATTRIB') {
        const isMtext = ent.type === 'MTEXT';
        let rawStr = '';
        if (isMtext) {
          for (const [c, v] of ent.codes) if (c === 3 || c === 1) rawStr += v;
        } else {
          rawStr = String(getOne(ent.codes, 1, '') || '');
        }
        const cleaned = cleanDxfText(rawStr);
        if (cleaned) {
          let tx = Number(getOne(ent.codes, 10, 0)) || 0;
          let ty = Number(getOne(ent.codes, 20, 0)) || 0;
          let tz = Number(getOne(ent.codes, 30, 0)) || 0;
          let hAlign = 'left';
          let vAlign = isMtext ? 'top' : 'alphabetic';
          if (isMtext) {
            const att = Number(getOne(ent.codes, 71, 1)) || 1;
            const col = (att - 1) % 3;
            const row = Math.floor((att - 1) / 3);
            hAlign = col === 1 ? 'center' : col === 2 ? 'right' : 'left';
            vAlign = row === 1 ? 'middle' : row === 2 ? 'bottom' : 'top';
          } else {
            const hCode = Number(getOne(ent.codes, 72, 0)) | 0;
            const vCode = Number(getOne(ent.codes, 73, 0)) | 0;
            if (hCode !== 0 || vCode !== 0) {
              const ax = getOne(ent.codes, 11, null), ay = getOne(ent.codes, 21, null);
              if (ax != null && ay != null && hCode !== 3 && hCode !== 5) {
                tx = Number(ax) || 0; ty = Number(ay) || 0; tz = Number(getOne(ent.codes, 31, tz)) || 0;
              }
              if (hCode === 1 || hCode === 4) hAlign = 'center';
              else if (hCode === 2) hAlign = 'right';
              if (vCode === 1) vAlign = 'bottom';
              else if (vCode === 2 || hCode === 4) vAlign = 'middle';
              else if (vCode === 3) vAlign = 'top';
            }
          }
          let rot = ((Number(getOne(ent.codes, 50, 0)) || 0) * Math.PI) / 180;
          if (isMtext && getOne(ent.codes, 50, null) == null && getOne(ent.codes, 11, null) != null) {
            const dx = Number(getOne(ent.codes, 11, 1)) || 0;
            const dy = Number(getOne(ent.codes, 21, 0)) || 0;
            if (Math.hypot(dx, dy) > 1e-6) rot = Math.atan2(dy, dx);
          }
          if (mat) rot += Math.atan2(mat[4], mat[0]);
          const height = (Number(getOne(ent.codes, 40, 2.5)) || 2.5) * matScale;
          const widthFactor = isMtext ? 1 : (Number(getOne(ent.codes, 41, 1)) || 1);
          const p = isMtext ? xform([tx, ty, tz]) : toWcs([tx, ty, tz]);
          texts.push({ part: pIdx, x: p[0], y: p[1], z: p[2], text: cleaned, height, rotation: rot, hAlign, vAlign, widthFactor, color });
        }
      } else if (ent.type === 'INSERT' && depth < 8) {
        const blkName = getOne(ent.codes, 2, '');
        const blk = blocks.get(blkName);
        if (blk && blk.entities.length) {
          const baseTx = Number(getOne(ent.codes, 10, 0)) || 0;
          const baseTy = Number(getOne(ent.codes, 20, 0)) || 0;
          const baseTz = Number(getOne(ent.codes, 30, 0)) || 0;
          const sx = Number(getOne(ent.codes, 41, 1)) || 1;
          const sy = Number(getOne(ent.codes, 42, 1)) || 1;
          const sz = Number(getOne(ent.codes, 43, 1)) || 1;
          const rot = ((Number(getOne(ent.codes, 50, 0)) || 0) * Math.PI) / 180;
          const cols = Math.min(64, Math.max(1, Number(getOne(ent.codes, 70, 1)) | 0));
          const rows = Math.min(64, Math.max(1, Number(getOne(ent.codes, 71, 1)) | 0));
          const colStep = Number(getOne(ent.codes, 44, 0)) || 0;
          const rowStep = Number(getOne(ent.codes, 45, 0)) || 0;
          const c = Math.cos(rot), s = Math.sin(rot);
          for (let r = 0; r < rows; r++) {
            for (let col = 0; col < cols; col++) {
              const ox = col * colStep, oy = r * rowStep;
              const localMat = makeInsertMatrix({
                tx: baseTx + ox * c - oy * s,
                ty: baseTy + ox * s + oy * c,
                tz: baseTz,
                sx, sy, sz, rot,
                bx: blk.base[0], by: blk.base[1], bz: blk.base[2],
              });
              const combined = mat ? mulMat34(mat, localMat) : localMat;
              const subCtx = { mat: combined, layer, color, lineTypeName: ltName };
              for (const sub of blk.entities) emitEntity(sub, subCtx, depth + 1);
            }
          }
        }
      } else if (ent.type === 'DIMENSION' && depth < 6) {
        const blkName = getOne(ent.codes, 2, '');
        const blk = blkName ? blocks.get(blkName) : null;
        if (blk && blk.entities.length) {
          const subCtx = { mat, layer, color, lineTypeName: ltName };
          for (const sub of blk.entities) emitEntity(sub, subCtx, depth + 1);
        } else {
          // Fallback when anonymous dimension block is absent
          const p1 = xform([Number(getOne(ent.codes, 13, 0)) || 0, Number(getOne(ent.codes, 23, 0)) || 0, Number(getOne(ent.codes, 33, 0)) || 0]);
          const p2 = xform([Number(getOne(ent.codes, 14, 0)) || 0, Number(getOne(ent.codes, 24, 0)) || 0, Number(getOne(ent.codes, 34, 0)) || 0]);
          if (Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) > 1e-6) {
            edges.push({ part: pIdx, color, lineType, points: [p1, p2] });
            const explicit = cleanDxfText(getOne(ent.codes, 1, ''));
            const dist = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
            const label = explicit && explicit !== '<>' ? explicit.replace(/<>/g, dist.toFixed(2)) : dist.toFixed(2);
            const mid = [
              getOne(ent.codes, 11, null) != null ? Number(getOne(ent.codes, 11, 0)) : (p1[0] + p2[0]) / 2,
              getOne(ent.codes, 21, null) != null ? Number(getOne(ent.codes, 21, 0)) : (p1[1] + p2[1]) / 2,
              (p1[2] + p2[2]) / 2,
            ];
            texts.push({ part: pIdx, x: mid[0], y: mid[1], z: mid[2], text: label, height: Math.max(1.5, dist * 0.04), rotation: 0, hAlign: 'center', vAlign: 'bottom', widthFactor: 1, color });
          }
        }
      }
    };

    let section = '';
    let curBlock = null;
    for (let i = 0; i < pairs.length;) {
      const [code, val] = pairs[i];
      if (code === 0 && val === 'SECTION' && i + 1 < pairs.length && pairs[i + 1][0] === 2) {
        section = pairs[i + 1][1].toUpperCase();
        i += 2;
        continue;
      }
      if (code === 0 && val === 'ENDSEC') { section = ''; curBlock = null; i += 1; continue; }

      if (section === 'HEADER' && code === 9 && val.toUpperCase() === '$INSUNITS') {
        if (i + 1 < pairs.length && pairs[i + 1][0] === 70) {
          const uCode = Number(pairs[i + 1][1]) | 0;
          if (DXF_INSUNITS[uCode]) unit = DXF_INSUNITS[uCode];
          i += 2;
          continue;
        }
      }

      if (section === 'TABLES' && code === 0 && val === 'LAYER') {
        const ent = readEntity(i);
        const lName = getOne(ent.codes, 2, '');
        const rawAci = Number(getOne(ent.codes, 62, 0)) || 0;
        const flags = Number(getOne(ent.codes, 70, 0)) | 0;
        const rawTc = getOne(ent.codes, 420, null);
        const lType = getOne(ent.codes, 6, '');
        if (lName) {
          layerDefs.set(lName, {
            aci: Math.abs(rawAci),
            trueColor: rawTc != null ? resolveTrueColor(rawTc) : null,
            hidden: rawAci < 0 || (flags & 1) === 1,
            lineType: lType,
          });
        }
        i = ent.next;
        continue;
      }

      if (section === 'TABLES' && code === 0 && val === 'LTYPE') {
        const ent = readEntity(i);
        const ltName = String(getOne(ent.codes, 2, '') || '').trim().toUpperCase();
        const segs = [];
        for (const [c, v] of ent.codes) if (c === 49) segs.push(Number(v) || 0);
        if (ltName && segs.length >= 2) {
          const absVals = segs.map((s) => Math.abs(s));
          const maxLen = Math.max(...absVals, 1e-4);
          const dash = segs.map((s) => (s === 0 ? 1.5 : Math.max(1.5, Math.min(14, (Math.abs(s) / maxLen) * 10))));
          ltypeDefs.set(ltName, dash);
        }
        i = ent.next;
        continue;
      }

      if (section === 'BLOCKS' && code === 0) {
        const uType = val.toUpperCase();
        if (uType === 'POLYLINE' && curBlock) {
          const poly = readPolyline(i);
          curBlock.entities.push(poly);
          i = poly.next;
          continue;
        }
        const ent = readEntity(i);
        if (ent.type === 'BLOCK') {
          const bName = getOne(ent.codes, 2, '');
          curBlock = {
            base: [Number(getOne(ent.codes, 10, 0)) || 0, Number(getOne(ent.codes, 20, 0)) || 0, Number(getOne(ent.codes, 30, 0)) || 0],
            entities: [],
          };
          if (bName) blocks.set(bName, curBlock);
        } else if (ent.type === 'ENDBLK') curBlock = null;
        else if (curBlock && ent.type !== 'ATTDEF') curBlock.entities.push(ent);
        i = ent.next;
        continue;
      }

      if (section === 'ENTITIES' && code === 0) {
        if (val.toUpperCase() === 'POLYLINE') {
          const poly = readPolyline(i);
          emitEntity(poly, null, 0);
          i = poly.next;
          continue;
        }
        const ent = readEntity(i);
        emitEntity(ent, null, 0);
        i = ent.next;
        if (ent.type === 'INSERT' && Number(getOne(ent.codes, 66, 0)) === 1) {
          while (i < pairs.length && pairs[i][0] === 0) {
            const sub = readEntity(i);
            i = sub.next;
            if (sub.type === 'SEQEND') break;
            if (sub.type === 'ATTRIB') emitEntity(sub, null, 0);
          }
        }
        continue;
      }
      i += 1;
    }

    const tmpBounds = emptyBounds();
    for (const e of edges) for (const p of e.points) expandBounds(tmpBounds, p[0], p[1], p[2] || 0);
    for (const f of fills) for (const r of f.rings) for (const p of r) expandBounds(tmpBounds, p[0], p[1], p[2] || 0);
    const zSpan = Number.isFinite(tmpBounds.min[2]) ? Math.abs(tmpBounds.max[2] - tmpBounds.min[2]) : 0;
    const xySpan = Number.isFinite(tmpBounds.min[0]) ? Math.max(tmpBounds.max[0] - tmpBounds.min[0], tmpBounds.max[1] - tmpBounds.min[1], 1) : 1;
    const is3d = triList.length > 0 || zSpan > xySpan * 0.01;

    return finalizeScene({
      mode: is3d ? '3d' : '2d',
      format: 'DXF',
      unit,
      parts,
      triList,
      edges,
      fills,
      points,
      texts,
      cadFeatures: { faces: [], circles: cadCircles },
    });
  }

  function bytesToBase64(bytes) {
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) bin += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64');
  }

  function parseDWG(input, name = 'drawing.dwg') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    const head = new TextDecoder().decode(bytes.subarray(0, Math.min(64, bytes.byteLength)));
    if (/^\s*0\r?\nSECTION\b/i.test(head)) {
      const scene = parseDXF(new TextDecoder().decode(bytes), name);
      scene.format = 'DWG';
      return scene;
    }

    const verMap = {
      AC1009: 'AutoCAD R11/R12', AC1012: 'AutoCAD R13', AC1014: 'AutoCAD R14',
      AC1015: 'AutoCAD 2000', AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007',
      AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013', AC1032: 'AutoCAD 2018+',
    };
    const verCode = /^AC\d{4}/.exec(head)?.[0] || '';
    const version = verCode ? `${verMap[verCode] || verCode} (${verCode})` : 'Binary DWG';

    const sentinel = [0x1f, 0x25, 0x6d, 0x07, 0xd4, 0x36, 0x28, 0x28, 0x9d, 0x57, 0xca, 0x3f, 0x9d, 0x44, 0x10, 0x2b];
    let previewImage = null;
    for (let i = 0; i + sentinel.length + 32 < bytes.length; i++) {
      let match = true;
      for (let j = 0; j < sentinel.length; j++) if (bytes[i + j] !== sentinel[j]) { match = false; break; }
      if (!match) continue;
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const imgCount = bytes[i + 20];
      let cur = i + 21;
      for (let k = 0; k < imgCount && cur + 9 <= bytes.length; k++) {
        const code = bytes[cur];
        const start = dv.getUint32(cur + 1, true);
        const len = dv.getUint32(cur + 5, true);
        cur += 9;
        if ((code === 2 || code === 6) && start + len <= bytes.length && len > 32) {
          const payload = bytes.subarray(start, start + len);
          if (code === 6 && payload[0] === 0x89 && payload[1] === 0x50) {
            previewImage = `data:image/png;base64,${bytesToBase64(payload)}`;
            break;
          }
          if (code === 2) {
            if (payload[0] === 0x42 && payload[1] === 0x4d) {
              previewImage = `data:image/bmp;base64,${bytesToBase64(payload)}`;
              break;
            }
            if (payload[0] === 0x28 && payload[1] === 0x00) {
              const bmp = new Uint8Array(14 + payload.length);
              const bdv = new DataView(bmp.buffer);
              bmp[0] = 0x42; bmp[1] = 0x4d;
              bdv.setUint32(2, bmp.length, true);
              const bpp = new DataView(payload.buffer, payload.byteOffset, payload.byteLength).getUint16(14, true);
              const paletteBytes = bpp <= 8 ? (1 << bpp) * 4 : 0;
              bdv.setUint32(10, 14 + 40 + paletteBytes, true);
              bmp.set(payload, 14);
              previewImage = `data:image/bmp;base64,${bytesToBase64(bmp)}`;
              break;
            }
          }
        }
      }
      if (previewImage) break;
    }

    const note = previewImage
      ? `${version} embedded drawing preview (install dwg2dxf for editable vector layers).`
      : `${version} binary file without embedded preview. Install LibreDWG (dwg2dxf) or export as DXF for interactive vector layers.`;

    return finalizeScene({
      mode: '2d',
      format: 'DWG',
      parts: [{ id: 'dwg-sheet', name: 'Drawing sheet', color: partColor(0) }],
      previewImage,
      version,
      note,
    });
  }

  function circleRing2D(cx, cy, r, segs = 28) {
    const pts = [];
    for (let i = 0; i < segs; i++) {
      const a = (Math.PI * 2 * i) / segs;
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0]);
    }
    return pts;
  }

  function rectRing2D(cx, cy, w, h, rotRad = 0) {
    const hw = w / 2, hh = h / 2;
    const c = Math.cos(rotRad), s = Math.sin(rotRad);
    return [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [cx + x * c - y * s, cy + x * s + y * c, 0]);
  }

  function obroundRing2D(cx, cy, w, h, segs = 12) {
    if (Math.abs(w - h) < 1e-6) return circleRing2D(cx, cy, w / 2, 28);
    const pts = [];
    if (w > h) {
      const r = h / 2, dx = (w - h) / 2;
      for (let i = 0; i <= segs; i++) { const a = -Math.PI / 2 + (Math.PI * i) / segs; pts.push([cx + dx + Math.cos(a) * r, cy + Math.sin(a) * r, 0]); }
      for (let i = 0; i <= segs; i++) { const a = Math.PI / 2 + (Math.PI * i) / segs; pts.push([cx - dx + Math.cos(a) * r, cy + Math.sin(a) * r, 0]); }
    } else {
      const r = w / 2, dy = (h - w) / 2;
      for (let i = 0; i <= segs; i++) { const a = (Math.PI * i) / segs; pts.push([cx + Math.cos(a) * r, cy + dy + Math.sin(a) * r, 0]); }
      for (let i = 0; i <= segs; i++) { const a = Math.PI + (Math.PI * i) / segs; pts.push([cx + Math.cos(a) * r, cy - dy + Math.sin(a) * r, 0]); }
    }
    return pts;
  }

  function stadiumRing2D(x1, y1, x2, y2, r, segs = 12) {
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
    if (len < 1e-6) return circleRing2D(x1, y1, r, 24);
    const ang = Math.atan2(dy, dx);
    const pts = [];
    for (let i = 0; i <= segs; i++) {
      const a = ang - Math.PI / 2 + (Math.PI * i) / segs;
      pts.push([x2 + Math.cos(a) * r, y2 + Math.sin(a) * r, 0]);
    }
    for (let i = 0; i <= segs; i++) {
      const a = ang + Math.PI / 2 + (Math.PI * i) / segs;
      pts.push([x1 + Math.cos(a) * r, y1 + Math.sin(a) * r, 0]);
    }
    return pts;
  }

  function evalMacroExpr(expr, vars) {
    const src = String(expr || '').replace(/\s+/g, '');
    let pos = 0;
    const parseExpr = () => {
      let val = parseTerm();
      while (pos < src.length && (src[pos] === '+' || src[pos] === '-')) {
        const op = src[pos++];
        const rhs = parseTerm();
        val = op === '+' ? val + rhs : val - rhs;
      }
      return val;
    };
    const parseTerm = () => {
      let val = parseFactor();
      while (pos < src.length && (src[pos] === 'x' || src[pos] === 'X' || src[pos] === '*' || src[pos] === '/')) {
        const op = src[pos++];
        const rhs = parseFactor();
        val = op === '/' ? (Math.abs(rhs) > 1e-12 ? val / rhs : 0) : val * rhs;
      }
      return val;
    };
    const parseFactor = () => {
      if (src[pos] === '+') { pos++; return parseFactor(); }
      if (src[pos] === '-') { pos++; return -parseFactor(); }
      if (src[pos] === '(') {
        pos++;
        const v = parseExpr();
        if (src[pos] === ')') pos++;
        return v;
      }
      if (src[pos] === '$') {
        pos++;
        let digits = '';
        while (pos < src.length && src[pos] >= '0' && src[pos] <= '9') digits += src[pos++];
        return vars[Number(digits)] || 0;
      }
      let num = '';
      while (pos < src.length && ((src[pos] >= '0' && src[pos] <= '9') || src[pos] === '.')) num += src[pos++];
      return Number(num) || 0;
    };
    const v = parseExpr();
    return Number.isFinite(v) ? v : 0;
  }

  function gerberLayerMeta(ext, fileFunc) {
    const f = String(fileFunc || '').toLowerCase();
    if (f.includes('profile')) return { name: 'Board Outline', color: '#ff5252', format: 'OUTLINE' };
    if (f.includes('paste')) return { name: f.includes('bot') ? 'Bottom Paste' : 'Top Paste', color: '#2dd4bf', format: 'PASTE' };
    if (f.includes('soldermask')) return { name: f.includes('bot') ? 'Bottom Mask' : 'Top Mask', color: '#22c55e', format: 'MASK' };
    if (f.includes('legend')) return { name: f.includes('bot') ? 'Bottom Silkscreen' : 'Top Silkscreen', color: '#e2e8f0', format: 'SILK' };
    if (f.includes('copper')) {
      if (f.includes('bot')) return { name: 'Bottom Copper', color: '#38bdf8', format: 'GERBER' };
      if (f.includes('inr') || /l[2-9]/.test(f)) return { name: 'Inner Copper', color: '#34d399', format: 'GERBER' };
      return { name: 'Top Copper', color: '#f59e0b', format: 'GERBER' };
    }
    const map = {
      gtl: { name: 'Top Copper', color: '#f59e0b', format: 'GERBER' },
      gbl: { name: 'Bottom Copper', color: '#38bdf8', format: 'GERBER' },
      g1: { name: 'Inner Copper 1', color: '#34d399', format: 'GERBER' },
      g2: { name: 'Inner Copper 2', color: '#60a5fa', format: 'GERBER' },
      g3: { name: 'Inner Copper 3', color: '#a78bfa', format: 'GERBER' },
      g4: { name: 'Inner Copper 4', color: '#f472b6', format: 'GERBER' },
      gts: { name: 'Top Solder Mask', color: '#22c55e', format: 'MASK' },
      gbs: { name: 'Bottom Solder Mask', color: '#10b981', format: 'MASK' },
      gto: { name: 'Top Silkscreen', color: '#e2e8f0', format: 'SILK' },
      gbo: { name: 'Bottom Silkscreen', color: '#cbd5e1', format: 'SILK' },
      gtp: { name: 'Top Solder Paste', color: '#2dd4bf', format: 'PASTE' },
      gbp: { name: 'Bottom Solder Paste', color: '#14b8a6', format: 'PASTE' },
      gko: { name: 'Board Outline', color: '#ff5252', format: 'OUTLINE' },
      gm1: { name: 'Board Outline', color: '#ff5252', format: 'OUTLINE' },
      gm2: { name: 'Mechanical 2', color: '#f97316', format: 'OUTLINE' },
    };
    return map[ext] || { name: 'Gerber Layer', color: '#f59e0b', format: 'GERBER' };
  }

  function parseGerber(text, name = 'layer.gtl') {
    const ext = extOf(name);
    const src = String(text || '');
    const tokens = [];
    for (let i = 0; i < src.length;) {
      const ch = src[i];
      if (ch === '\r' || ch === '\n' || ch === ' ' || ch === '\t') { i++; continue; }
      if (ch === '%') {
        const end = src.indexOf('%', i + 1);
        if (end < 0) break;
        tokens.push({ ext: true, body: src.slice(i + 1, end).replace(/[\r\n]/g, '') });
        i = end + 1;
      } else {
        const end = src.indexOf('*', i);
        if (end < 0) break;
        const body = src.slice(i, end).replace(/[\r\n]/g, '').trim();
        if (body) tokens.push({ ext: false, body });
        i = end + 1;
      }
    }

    let unit = 'mm';
    let zeroMode = 'L';
    let coordMode = 'A';
    let xInt = 4, xDec = 6, yInt = 4, yDec = 6;
    let fileFunc = '';
    let isClear = false;
    let curAperFunc = '';
    let curAperture = null;
    let interp = 'G01';
    let multiQuad = true;
    let inRegion = false;
    let regionRings = [];
    let curRing = [];
    let curX = 0, curY = 0;
    let lastD = 2;
    let seq = 0;

    const macros = new Map();
    const apertures = new Map();
    const edges = [];
    const fills = [];
    const cadCircles = [];

    for (const tok of tokens) {
      if (tok.ext && tok.body.startsWith('TF.FileFunction,')) {
        fileFunc = tok.body.slice('TF.FileFunction,'.length).replace(/\*$/, '');
        break;
      }
    }
    const baseMeta = gerberLayerMeta(ext, fileFunc);
    const parts = [];
    const partMap = new Map();
    const SUB_COLORS = {
      Conductor: baseMeta.color,
      'SMD Pads': '#fbbf24',
      'Via Pads': '#e040fb',
      'Component Pads': '#38bdf8',
      'Heatsink Pads': '#fb7185',
      'Copper Pour': baseMeta.color,
      'Clearance': baseMeta.color,
    };
    const getSubPart = (label) => {
      const key = label || baseMeta.name;
      if (partMap.has(key)) return partMap.get(key);
      const idx = parts.length;
      const color = (baseMeta.format === 'GERBER' && SUB_COLORS[key]) ? SUB_COLORS[key] : baseMeta.color;
      parts.push({ id: `gerber-${idx + 1}`, name: key, color });
      partMap.set(key, idx);
      return idx;
    };

    const aperFuncLabel = (fn) => {
      if (!fn) return baseMeta.name;
      const head = fn.split(',')[0].trim();
      if (head === 'Conductor' || head === 'NonConductor') return 'Conductor';
      if (head === 'SMDPad') return 'SMD Pads';
      if (head === 'ViaPad') return 'Via Pads';
      if (head === 'ComponentPad') return 'Component Pads';
      if (head === 'HeatsinkPad' || head === 'ThermalPad') return 'Heatsink Pads';
      if (head === 'Profile') return 'Board Outline';
      if (head === 'Legend') return baseMeta.name;
      return baseMeta.name;
    };

    const parseCoord = (raw, intD, decD) => {
      if (!raw) return 0;
      const neg = raw[0] === '-';
      const digits = raw.replace(/^[+-]/, '');
      let v;
      if (zeroMode === 'T') {
        const padded = digits.padEnd(intD + decD, '0');
        v = Number(padded) / Math.pow(10, decD);
      } else {
        v = Number(digits) / Math.pow(10, decD);
      }
      return neg ? -v : v;
    };

    const evalMacroShapes = (macroLines, params) => {
      const vars = [0, ...params];
      const rings = [];
      let approxDia = 0.2;
      for (const line of macroLines) {
        if (!line) continue;
        const assign = /^\$(\d+)\s*=\s*(.+)$/.exec(line);
        if (assign) {
          vars[Number(assign[1])] = evalMacroExpr(assign[2], vars);
          continue;
        }
        const fields = line.split(',').map((s) => s.trim());
        const code = Number(fields[0]);
        if (code === 0) continue;
        const vals = fields.slice(1).map((f) => evalMacroExpr(f, vars));
        if (code === 1 && vals.length >= 4) {
          if (vals[0] === 0) continue;
          const r = vals[1] / 2;
          if (r > 0) {
            const rot = ((vals[4] || 0) * Math.PI) / 180;
            const c = Math.cos(rot), s = Math.sin(rot);
            const cx = vals[2] * c - vals[3] * s, cy = vals[2] * s + vals[3] * c;
            rings.push(circleRing2D(cx, cy, r, 16));
            approxDia = Math.max(approxDia, vals[1]);
          }
        } else if (code === 4 && vals.length >= 6) {
          if (vals[0] === 0) continue;
          const nVerts = Math.max(0, vals[1] | 0);
          const rot = ((vals[2 + (nVerts + 1) * 2] || 0) * Math.PI) / 180;
          const c = Math.cos(rot), s = Math.sin(rot);
          const ring = [];
          for (let k = 0; k < nVerts; k++) {
            const px = vals[2 + k * 2] || 0, py = vals[3 + k * 2] || 0;
            ring.push([px * c - py * s, px * s + py * c, 0]);
          }
          if (ring.length >= 3) rings.push(ring);
        } else if ((code === 20 || code === 2) && vals.length >= 6) {
          if (vals[0] === 0) continue;
          const w = vals[1];
          const rot = ((vals[6] || 0) * Math.PI) / 180;
          const c = Math.cos(rot), s = Math.sin(rot);
          const x1 = vals[2] * c - vals[3] * s, y1 = vals[2] * s + vals[3] * c;
          const x2 = vals[4] * c - vals[5] * s, y2 = vals[4] * s + vals[5] * c;
          const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy);
          if (len > 1e-7 && w > 0) {
            const nx = (-dy / len) * (w / 2), ny = (dx / len) * (w / 2);
            rings.push([[x1 + nx, y1 + ny, 0], [x2 + nx, y2 + ny, 0], [x2 - nx, y2 - ny, 0], [x1 - nx, y1 - ny, 0]]);
            approxDia = Math.max(approxDia, w);
          }
        } else if (code === 21 && vals.length >= 5) {
          if (vals[0] === 0) continue;
          const rot = ((vals[5] || 0) * Math.PI) / 180;
          rings.push(rectRing2D(vals[3], vals[4], vals[1], vals[2], rot));
          approxDia = Math.max(approxDia, Math.min(vals[1], vals[2]));
        } else if (code === 22 && vals.length >= 5) {
          if (vals[0] === 0) continue;
          const rot = ((vals[5] || 0) * Math.PI) / 180;
          rings.push(rectRing2D(vals[3] + vals[1] / 2, vals[4] + vals[2] / 2, vals[1], vals[2], rot));
          approxDia = Math.max(approxDia, Math.min(vals[1], vals[2]));
        } else if (code === 5 && vals.length >= 5) {
          if (vals[0] === 0) continue;
          const nV = Math.max(3, vals[1] | 0);
          const r = vals[4] / 2, rot = ((vals[5] || 0) * Math.PI) / 180;
          const ring = [];
          for (let k = 0; k < nV; k++) {
            const a = rot + (Math.PI * 2 * k) / nV;
            ring.push([vals[2] + Math.cos(a) * r, vals[3] + Math.sin(a) * r, 0]);
          }
          rings.push(ring);
          approxDia = Math.max(approxDia, vals[4]);
        }
      }
      return { rings, dia: approxDia };
    };

    const sampleGerberArc = (x0, y0, x1, y1, iOff, jOff, cw) => {
      let cx = x0 + iOff, cy = y0 + jOff;
      if (!multiQuad) {
        const ai = Math.abs(iOff), aj = Math.abs(jOff);
        let bestErr = Infinity;
        for (const [si, sj] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) {
          const tcx = x0 + si * ai, tcy = y0 + sj * aj;
          const r0 = Math.hypot(x0 - tcx, y0 - tcy), r1 = Math.hypot(x1 - tcx, y1 - tcy);
          const a0 = Math.atan2(y0 - tcy, x0 - tcx), a1 = Math.atan2(y1 - tcy, x1 - tcx);
          let sw = a1 - a0;
          if (cw) { if (sw > 1e-6) sw -= Math.PI * 2; }
          else { if (sw < -1e-6) sw += Math.PI * 2; }
          const err = Math.abs(r0 - r1) + (Math.abs(sw) > Math.PI / 2 + 0.02 ? 1e3 : 0);
          if (err < bestErr) { bestErr = err; cx = tcx; cy = tcy; }
        }
      }
      const r = Math.hypot(x0 - cx, y0 - cy);
      if (r < 1e-8) return [[x0, y0, 0], [x1, y1, 0]];
      const a0 = Math.atan2(y0 - cy, x0 - cx);
      const a1 = Math.atan2(y1 - cy, x1 - cx);
      let sweep = a1 - a0;
      const samePt = Math.hypot(x1 - x0, y1 - y0) < 1e-6;
      if (cw) {
        if (samePt) sweep = -Math.PI * 2;
        else if (sweep >= -1e-9) sweep -= Math.PI * 2;
      } else {
        if (samePt) sweep = Math.PI * 2;
        else if (sweep <= 1e-9) sweep += Math.PI * 2;
      }
      const segs = Math.max(8, Math.min(48, Math.ceil((Math.abs(sweep) / (Math.PI * 2)) * 48)));
      const pts = [];
      for (let k = 0; k <= segs; k++) {
        const a = a0 + (sweep * k) / segs;
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r, 0]);
      }
      pts[pts.length - 1] = [x1, y1, 0];
      return pts;
    };

    const flashAperture = (ap, x, y) => {
      if (!ap) return;
      const pIdx = getSubPart(aperFuncLabel(ap.func));
      const col = parts[pIdx].color;
      const rings = [];
      if (ap.kind === 'C') {
        if (ap.dia > 0) {
          rings.push(circleRing2D(x, y, ap.dia / 2, 24));
          if (ap.hole > 0 && ap.hole < ap.dia) rings.push(circleRing2D(x, y, ap.hole / 2, 16).reverse());
          if (!isClear) cadCircles.push({ center: [x, y, 0], normal: [0, 0, 1], radius: ap.dia / 2, diameter: ap.dia, part: pIdx });
        }
      } else if (ap.kind === 'R') {
        rings.push(rectRing2D(x, y, ap.w, ap.h));
        if (ap.hole > 0) rings.push(circleRing2D(x, y, ap.hole / 2, 16).reverse());
      } else if (ap.kind === 'O') {
        rings.push(obroundRing2D(x, y, ap.w, ap.h, 10));
        if (ap.hole > 0) rings.push(circleRing2D(x, y, ap.hole / 2, 16).reverse());
      } else if (ap.kind === 'P') {
        const r = ap.dia / 2, rot = (ap.rot * Math.PI) / 180;
        const ring = [];
        for (let k = 0; k < ap.verts; k++) {
          const a = rot + (Math.PI * 2 * k) / ap.verts;
          ring.push([x + Math.cos(a) * r, y + Math.sin(a) * r, 0]);
        }
        rings.push(ring);
        if (ap.hole > 0) rings.push(circleRing2D(x, y, ap.hole / 2, 16).reverse());
      } else if (ap.kind === 'M') {
        for (const localRing of ap.rings) {
          rings.push(localRing.map((p) => [x + p[0], y + p[1], 0]));
        }
      }
      if (rings.length) {
        if (ap.kind === 'M') {
          // Macro primitives may overlap (e.g. RoundRect circles + box); emit each primitive so evenodd never punches intersections.
          for (const r of rings) {
            fills.push({ part: pIdx, color: col, rings: [r], opacity: isClear ? 1 : 0.9, clear: isClear, seq: seq++ });
          }
        } else {
          fills.push({ part: pIdx, color: col, rings, opacity: isClear ? 1 : 0.9, clear: isClear, seq: seq++ });
        }
      }
    };

    for (const tok of tokens) {
      if (tok.ext) {
        const b = tok.body;
        if (b.startsWith('FS')) {
          const m = /^FS([LT])([AI])X(\d)(\d)Y(\d)(\d)/.exec(b);
          if (m) { zeroMode = m[1]; coordMode = m[2]; xInt = Number(m[3]); xDec = Number(m[4]); yInt = Number(m[5]); yDec = Number(m[6]); }
        } else if (b.startsWith('MO')) {
          if (b.startsWith('MOIN')) unit = 'in';
          else if (b.startsWith('MOMM')) unit = 'mm';
        } else if (b.startsWith('LP')) {
          isClear = b[2] === 'C';
        } else if (b.startsWith('TA.AperFunction,')) {
          curAperFunc = b.slice('TA.AperFunction,'.length).replace(/\*$/, '');
        } else if (b.startsWith('TD')) {
          if (b === 'TD*' || b === 'TD' || b.startsWith('TD.AperFunction')) curAperFunc = '';
        } else if (b.startsWith('AM')) {
          const partsAm = b.slice(2).split('*').filter(Boolean);
          if (partsAm.length >= 2) macros.set(partsAm[0].trim(), partsAm.slice(1));
        } else if (b.startsWith('ADD')) {
          const m = /^ADD(\d+)([A-Za-z_.$][A-Za-z0-9_.$]*)(?:,([^*]+))?/.exec(b);
          if (m) {
            const code = Number(m[1]);
            const type = m[2];
            const args = m[3] ? m[3].split('X').map((s) => Number(s) || 0) : [];
            if (type === 'C') {
              apertures.set(code, { kind: 'C', dia: args[0] || 0, hole: args[1] || 0, func: curAperFunc });
            } else if (type === 'R') {
              apertures.set(code, { kind: 'R', w: args[0] || 0, h: args[1] ?? args[0] ?? 0, hole: args[2] || 0, dia: Math.min(args[0] || 0, args[1] ?? args[0] ?? 0), func: curAperFunc });
            } else if (type === 'O') {
              apertures.set(code, { kind: 'O', w: args[0] || 0, h: args[1] ?? args[0] ?? 0, hole: args[2] || 0, dia: Math.min(args[0] || 0, args[1] ?? args[0] ?? 0), func: curAperFunc });
            } else if (type === 'P') {
              apertures.set(code, { kind: 'P', dia: args[0] || 0, verts: Math.max(3, (args[1] | 0) || 4), rot: args[2] || 0, hole: args[3] || 0, func: curAperFunc });
            } else if (macros.has(type)) {
              const built = evalMacroShapes(macros.get(type), args);
              apertures.set(code, { kind: 'M', rings: built.rings, dia: built.dia, func: curAperFunc });
            }
          }
        }
        continue;
      }

      const cmd = tok.body;
      if (cmd.startsWith('G04')) continue;
      if (cmd === 'M02' || cmd === 'M00') break;
      if (cmd === 'G70') { unit = 'in'; continue; }
      if (cmd === 'G71') { unit = 'mm'; continue; }
      if (cmd === 'G90') { coordMode = 'A'; continue; }
      if (cmd === 'G91') { coordMode = 'I'; continue; }
      if (cmd === 'G74') { multiQuad = false; continue; }
      if (cmd === 'G75') { multiQuad = true; continue; }
      if (cmd === 'G36') { inRegion = true; regionRings = []; curRing = []; continue; }
      if (cmd === 'G37') {
        if (curRing.length >= 3) regionRings.push(curRing);
        if (regionRings.length) {
          const pIdx = getSubPart(baseMeta.format === 'GERBER' ? 'Copper Pour' : baseMeta.name);
          fills.push({ part: pIdx, color: parts[pIdx].color, rings: regionRings, opacity: isClear ? 1 : 0.72, clear: isClear, union: true, seq: seq++ });
        }
        inRegion = false; regionRings = []; curRing = [];
        continue;
      }

      let rest = cmd;
      while (true) {
        const gm = /^G0?([123]|54|55|74|75)/.exec(rest);
        if (!gm) break;
        const g = gm[1];
        if (g === '1') interp = 'G01';
        else if (g === '2') interp = 'G02';
        else if (g === '3') interp = 'G03';
        else if (g === '74') multiQuad = false;
        else if (g === '75') multiQuad = true;
        rest = rest.slice(gm[0].length);
      }

      const selOnly = /^D(\d+)$/.exec(rest);
      if (selOnly && Number(selOnly[1]) >= 10) {
        curAperture = apertures.get(Number(selOnly[1])) || curAperture;
        continue;
      }

      const xm = /X([+-]?\d+)/.exec(rest);
      const ym = /Y([+-]?\d+)/.exec(rest);
      const im = /I([+-]?\d+)/.exec(rest);
      const jm = /J([+-]?\d+)/.exec(rest);
      const dm = /D0?(\d+)/.exec(rest);
      const dCode = dm ? Number(dm[1]) : (xm || ym ? lastD : 0);
      if (dCode >= 10) { curAperture = apertures.get(dCode) || curAperture; continue; }

      const nx = xm ? (coordMode === 'I' ? curX + parseCoord(xm[1], xInt, xDec) : parseCoord(xm[1], xInt, xDec)) : curX;
      const ny = ym ? (coordMode === 'I' ? curY + parseCoord(ym[1], yInt, yDec) : parseCoord(ym[1], yInt, yDec)) : curY;
      const iOff = im ? parseCoord(im[1], xInt, xDec) : 0;
      const jOff = jm ? parseCoord(jm[1], yInt, yDec) : 0;

      if (dCode === 1) {
        lastD = 1;
        const pts = (interp === 'G02' || interp === 'G03')
          ? sampleGerberArc(curX, curY, nx, ny, iOff, jOff, interp === 'G02')
          : [[curX, curY, 0], [nx, ny, 0]];
        if (inRegion) {
          if (!curRing.length) curRing.push(...pts);
          else curRing.push(...pts.slice(1));
        } else {
          const pIdx = getSubPart(aperFuncLabel(curAperture?.func));
          edges.push({ part: pIdx, color: parts[pIdx].color, width: curAperture?.dia || 0, points: pts, clear: isClear, seq: seq++ });
        }
        curX = nx; curY = ny;
      } else if (dCode === 2) {
        lastD = 2;
        if (inRegion && curRing.length >= 3) { regionRings.push(curRing); curRing = []; }
        else if (inRegion) curRing = [];
        curX = nx; curY = ny;
      } else if (dCode === 3) {
        lastD = 3;
        curX = nx; curY = ny;
        if (!inRegion) flashAperture(curAperture, curX, curY);
      }
    }

    const empty = !edges.some((e) => !e.clear) && !fills.some((f) => !f.clear);
    if (empty) {
      edges.length = 0;
      fills.length = 0;
      parts.length = 0;
      parts.push({ id: 'gerber-1', name: baseMeta.name, color: baseMeta.color });
    }
    return finalizeScene({
      mode: '2d',
      format: baseMeta.format,
      unit,
      parts,
      edges,
      fills,
      cadFeatures: { faces: [], circles: cadCircles },
      note: empty ? `Empty ${baseMeta.name} layer (no pads or traces)` : '',
    });
  }

  const DRILL_PALETTE = ['#38bdf8', '#e040fb', '#ffd740', '#4ade80', '#ff6b6b', '#fb923c', '#a78bfa', '#2dd4bf'];

  function parseExcellon(text, name = 'drill.drl') {
    const lines = String(text || '').split(/\r?\n/);
    let unit = 'mm';
    let zeroMode = 'TZ';
    let intDig = 3, decDig = 3;
    let absMode = true;
    let inHeader = false;
    let curTool = 0;
    let curX = 0, curY = 0;
    let fileIsNpth = /npth/i.test(name);
    let pendingAperHint = '';

    const tools = new Map();
    const parts = [];
    const toolPartMap = new Map();
    const edges = [];
    const fills = [];
    const points = [];
    const cadCircles = [];

    const parseDrillCoord = (raw) => {
      if (raw.includes('.')) return Number(raw) || 0;
      const neg = raw[0] === '-';
      const digits = raw.replace(/^[+-]/, '');
      let v;
      if (zeroMode === 'LZ') {
        v = Number(digits) / Math.pow(10, decDig);
      } else {
        const total = intDig + decDig;
        const padded = digits.length >= total ? digits : digits.padEnd(total, '0');
        v = Number(padded) / Math.pow(10, decDig);
      }
      return neg ? -v : v;
    };

    const getToolPart = (toolNum) => {
      if (toolPartMap.has(toolNum)) return toolPartMap.get(toolNum);
      const t = tools.get(toolNum) || { dia: 0.5, hint: '' };
      const idx = parts.length;
      const tag = /via/i.test(t.hint) ? 'Via' : (/npth|nonplated/i.test(t.hint) || fileIsNpth) ? 'NPTH' : 'PTH';
      const diaStr = t.dia >= 1 ? t.dia.toFixed(2) : t.dia.toFixed(3).replace(/0$/, '');
      const label = `T${toolNum} · Ø ${diaStr} ${unit} (${tag})`;
      const color = tag === 'NPTH' ? '#ff5252' : DRILL_PALETTE[idx % DRILL_PALETTE.length];
      parts.push({ id: `drill-t${toolNum}`, name: label, color });
      toolPartMap.set(toolNum, idx);
      return idx;
    };

    const emitHit = (x, y) => {
      const t = tools.get(curTool) || { dia: unit === 'in' ? 0.02 : 0.5, hint: '' };
      const r = Math.max(1e-4, t.dia / 2);
      const pIdx = getToolPart(curTool || 1);
      const col = parts[pIdx].color;
      const ring = circleRing2D(x, y, r, 24);
      fills.push({ part: pIdx, color: col, rings: [ring], opacity: 0.32 });
      edges.push({ part: pIdx, color: col, closed: true, points: [...ring, ring[0]] });
      points.push({ part: pIdx, color: col, x, y, z: 0 });
      cadCircles.push({ center: [x, y, 0], normal: [0, 0, 1], radius: r, diameter: r * 2, part: pIdx });
    };

    const emitSlot = (x1, y1, x2, y2) => {
      const t = tools.get(curTool) || { dia: unit === 'in' ? 0.02 : 0.5, hint: '' };
      const r = Math.max(1e-4, t.dia / 2);
      const pIdx = getToolPart(curTool || 1);
      const col = parts[pIdx].color;
      const ring = stadiumRing2D(x1, y1, x2, y2, r, 12);
      fills.push({ part: pIdx, color: col, rings: [ring], opacity: 0.32 });
      edges.push({ part: pIdx, color: col, closed: true, points: [...ring, ring[0]] });
      points.push({ part: pIdx, color: col, x: (x1 + x2) / 2, y: (y1 + y2) / 2, z: 0 });
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith(';')) {
        if (/NonPlated|NPTH/i.test(line)) fileIsNpth = true;
        const ap = /TA\.AperFunction,(.+)/i.exec(line);
        if (ap) pendingAperHint = ap[1].trim();
        const fmt = /FORMAT=\{\s*(\d):(\d)/i.exec(line);
        if (fmt) { intDig = Number(fmt[1]); decDig = Number(fmt[2]); }
        continue;
      }
      if (line === 'M48') { inHeader = true; continue; }
      if (line === '%' || line === 'M95') { inHeader = false; continue; }
      if (line === 'M30' || line === 'M00') break;
      if (/^METRIC/i.test(line)) {
        unit = 'mm'; intDig = 3; decDig = 3;
        if (/,LZ/i.test(line)) zeroMode = 'LZ';
        else if (/,TZ/i.test(line)) zeroMode = 'TZ';
        const zf = /,(0+)\.(0+)/.exec(line);
        if (zf) { intDig = zf[1].length; decDig = zf[2].length; }
        continue;
      }
      if (/^INCH/i.test(line)) {
        unit = 'in'; intDig = 2; decDig = 4;
        if (/,LZ/i.test(line)) zeroMode = 'LZ';
        else if (/,TZ/i.test(line)) zeroMode = 'TZ';
        const zf = /,(0+)\.(0+)/.exec(line);
        if (zf) { intDig = zf[1].length; decDig = zf[2].length; }
        continue;
      }
      if (line === 'G90') { absMode = true; continue; }
      if (line === 'G91') { absMode = false; continue; }
      if (line === 'M71') { unit = 'mm'; continue; }
      if (line === 'M72') { unit = 'in'; continue; }

      const tDef = /^T0*(\d+)[^C]*C([0-9.]+)/i.exec(line);
      if (tDef) {
        tools.set(Number(tDef[1]), { dia: Number(tDef[2]) || 0.5, hint: pendingAperHint });
        pendingAperHint = '';
        continue;
      }
      const tSel = /^T0*(\d+)$/i.exec(line);
      if (tSel && !inHeader) {
        curTool = Number(tSel[1]);
        continue;
      }
      if (inHeader) continue;

      const slot = /X([+-]?[0-9.]+)?(?:Y([+-]?[0-9.]+))?G85(?:X([+-]?[0-9.]+))?(?:Y([+-]?[0-9.]+))?/i.exec(line);
      if (slot) {
        const x1 = slot[1] ? (absMode ? parseDrillCoord(slot[1]) : curX + parseDrillCoord(slot[1])) : curX;
        const y1 = slot[2] ? (absMode ? parseDrillCoord(slot[2]) : curY + parseDrillCoord(slot[2])) : curY;
        const x2 = slot[3] ? (absMode ? parseDrillCoord(slot[3]) : x1 + parseDrillCoord(slot[3])) : x1;
        const y2 = slot[4] ? (absMode ? parseDrillCoord(slot[4]) : y1 + parseDrillCoord(slot[4])) : y1;
        emitSlot(x1, y1, x2, y2);
        curX = x2; curY = y2;
        continue;
      }

      const xm = /X([+-]?[0-9.]+)/i.exec(line);
      const ym = /Y([+-]?[0-9.]+)/i.exec(line);
      if (xm || ym) {
        const nx = xm ? (absMode ? parseDrillCoord(xm[1]) : curX + parseDrillCoord(xm[1])) : curX;
        const ny = ym ? (absMode ? parseDrillCoord(ym[1]) : curY + parseDrillCoord(ym[1])) : curY;
        emitHit(nx, ny);
        curX = nx; curY = ny;
      }
    }

    return finalizeScene({
      mode: '2d',
      format: 'DRILL',
      unit,
      parts,
      edges,
      fills,
      points,
      cadFeatures: { faces: [], circles: cadCircles },
    });
  }

  function estimatePackageSize(pkg, unit) {
    const p = String(pkg || '').toUpperCase();
    let w = 2.0, h = 1.4;
    if (/0201/.test(p)) { w = 0.7; h = 0.4; }
    else if (/0402/.test(p)) { w = 1.1; h = 0.6; }
    else if (/0603/.test(p)) { w = 1.7; h = 0.9; }
    else if (/0805/.test(p)) { w = 2.1; h = 1.3; }
    else if (/1206/.test(p)) { w = 3.3; h = 1.7; }
    else if (/1210/.test(p)) { w = 3.3; h = 2.6; }
    else if (/SOT[-_]?23/.test(p)) { w = 3.0; h = 2.5; }
    else if (/SOT[-_]?223/.test(p)) { w = 6.6; h = 5.4; }
    else if (/WROOM|ESP32/.test(p)) { w = 18.0; h = 25.5; }
    else if (/USB[-_]?C/.test(p)) { w = 9.0; h = 7.4; }
    else if (/EC11/.test(p)) { w = 12.0; h = 12.5; }
    else if (/QFN|TQFN|DFN|SOIC|SSOP|TSSOP|QFP|BGA/.test(p)) {
      const m = /(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)MM/i.exec(p);
      if (m) { w = Number(m[1]); h = Number(m[2]); }
      else { w = 4.5; h = 4.5; }
    }
    const scale = unit === 'in' ? 1 / 25.4 : unit === 'mil' ? 1000 / 25.4 : 1;
    return [w * scale, h * scale];
  }

  function parsePickAndPlace(text, name = 'board.pos') {
    const lines = String(text || '').split(/\r?\n/);
    let unit = 'mm';
    const rows = [];
    let csvCols = null;

    const parseNumUnit = (raw) => {
      const s = String(raw || '').trim();
      if (/mil$/i.test(s)) unit = 'mil';
      else if (/in$/i.test(s)) unit = 'in';
      else if (/mm$/i.test(s)) unit = 'mm';
      return Number(s.replace(/(?:mm|in|mil|deg|°)$/i, '').trim());
    };

    const splitCsvLine = (line) => {
      const out = [];
      let cur = '', inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') { inQ = !inQ; continue; }
        if (ch === ',' && !inQ) { out.push(cur.trim()); cur = ''; continue; }
        cur += ch;
      }
      out.push(cur.trim());
      return out;
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      if (line.startsWith('#')) {
        if (/Unit\s*=\s*in/i.test(line)) unit = 'in';
        else if (/Unit\s*=\s*mm/i.test(line)) unit = 'mm';
        else if (/Unit\s*=\s*mil/i.test(line)) unit = 'mil';
        continue;
      }
      if (!csvCols && line.includes(',') && /(?:designator|ref)\b/i.test(line) && /(?:mid\s*x|posx|x)\b/i.test(line)) {
        const hdr = splitCsvLine(line).map((h) => h.toLowerCase());
        csvCols = {
          ref: hdr.findIndex((h) => /^(?:designator|ref|reference)$/.test(h)),
          val: hdr.findIndex((h) => /^(?:val|value|comment)$/.test(h)),
          pkg: hdr.findIndex((h) => /^(?:package|footprint)$/.test(h)),
          x: hdr.findIndex((h) => /^(?:mid\s*x|posx|center-x|x)$/.test(h)),
          y: hdr.findIndex((h) => /^(?:mid\s*y|posy|center-y|y)$/.test(h)),
          rot: hdr.findIndex((h) => /^(?:rot|rotation|angle)$/.test(h)),
          side: hdr.findIndex((h) => /^(?:side|layer)$/.test(h)),
        };
        continue;
      }
      if (csvCols) {
        const cols = splitCsvLine(line);
        const ref = cols[csvCols.ref] || '';
        const x = parseNumUnit(cols[csvCols.x]);
        const y = parseNumUnit(cols[csvCols.y]);
        const rot = csvCols.rot >= 0 ? (parseNumUnit(cols[csvCols.rot]) || 0) : 0;
        const side = csvCols.side >= 0 ? (cols[csvCols.side] || 'top') : 'top';
        const pkg = csvCols.pkg >= 0 ? (cols[csvCols.pkg] || '') : '';
        if (ref && Number.isFinite(x) && Number.isFinite(y)) rows.push({ ref, pkg, x, y, rot, bottom: /bot|b\.cu|^b$/i.test(side) });
      } else {
        const toks = line.split(/\s+/);
        if (toks.length >= 5) {
          const sideTok = toks[toks.length - 1];
          const rot = parseNumUnit(toks[toks.length - 2]);
          const y = parseNumUnit(toks[toks.length - 3]);
          const x = parseNumUnit(toks[toks.length - 4]);
          const ref = toks[0];
          const pkg = toks.length >= 7 ? toks[2] : '';
          if (ref && Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(rot)) {
            rows.push({ ref, pkg, x, y, rot, bottom: /bot|b\.cu|^b$/i.test(sideTok) });
          }
        }
      }
    }

    const parts = [
      { id: 'cpl-top', name: 'Top Placement', color: '#f59e0b' },
      { id: 'cpl-bottom', name: 'Bottom Placement', color: '#38bdf8' },
    ];
    const edges = [];
    const fills = [];
    const points = [];
    const texts = [];

    for (const r of rows) {
      const pIdx = r.bottom ? 1 : 0;
      const col = parts[pIdx].color;
      const [w, h] = estimatePackageSize(r.pkg, unit);
      const rad = (r.rot * Math.PI) / 180;
      const ring = rectRing2D(r.x, r.y, w, h, rad);
      fills.push({ part: pIdx, color: col, rings: [ring], opacity: 0.16 });
      edges.push({ part: pIdx, color: col, closed: true, points: [...ring, ring[0]] });
      const c = Math.cos(rad), s = Math.sin(rad);
      const tipX = r.x + c * (w * 0.45), tipY = r.y + s * (w * 0.45);
      edges.push({ part: pIdx, color: col, points: [[r.x, r.y, 0], [tipX, tipY, 0]] });
      points.push({ part: pIdx, color: col, x: r.x, y: r.y, z: 0 });
      const textH = Math.max(unit === 'in' ? 0.035 : 0.9, Math.min(unit === 'in' ? 0.08 : 2.0, Math.min(w, h) * 0.55));
      const topHalf = (Math.abs(w * s) + Math.abs(h * c)) / 2;
      texts.push({ part: pIdx, x: r.x, y: r.y + topHalf + textH * 0.28, z: 0, text: r.ref, height: textH, rotation: 0, hAlign: 'center', vAlign: 'bottom', widthFactor: 0.92, color: col });
    }

    return finalizeScene({
      mode: '2d',
      format: 'CPL',
      unit,
      parts,
      edges,
      fills,
      points,
      texts,
    });
  }

  // cad-gcode.ts ships inside the same file (see build-webview.mts); tests load it as a module.
  const cadGcode = () => (globalThis as any).cadGcode || require('./cad-gcode.ts');
  function parseCad(input, name = '', formatOverride = '') {
    const ext = (formatOverride || extOf(name)).replace(/^\./, '').toLowerCase();
    const asText = () => (input instanceof Uint8Array ? new TextDecoder().decode(input) : String(input || ''));
    if (ext === 'stl') return parseSTL(input, name);
    if (ext === 'obj') return parseOBJ(asText(), name);
    if (ext === 'step' || ext === 'stp') return parseSTEP(asText(), name);
    if (ext === 'igs' || ext === 'iges') return parseIGES(asText(), name);
    if (GCODE_EXTS.has(ext)) return cadGcode().parseGcode(input, name);
    if (ext === '3mf') {
      // Bambu Studio and OrcaSlicer pack a sliced plate as .gcode.3mf.
      const plate = /\.gcode\.3mf$/i.test(name) && input instanceof Uint8Array ? [...unzipEntries(input, (entry) => /^metadata\/plate_\d+\.gcode$/i.test(entry))].sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))[0] : null;
      return plate ? cadGcode().parseGcode(plate[1], name) : parse3MF(input, name);
    }
    if (ext === 'ply') return parsePLY(input, name);
    if (ext === 'splat') return parseSplat(input, name);
    if (ext === 'spz') return parseSPZ(input, name);
    if (ext === 'glb' || ext === 'gltf' || ext === 'vrm') return parseGLTF(input, name);
    if (ext === 'off') return parseOFF(asText(), name);
    if (ext === 'amf') return parseAMF(asText(), name);
    if (ext === 'dxf') return parseDXF(asText(), name);
    if (ext === 'dwg') return parseDWG(input, name);
    if (GERBER_EXTS.has(ext)) return parseGerber(asText(), name);
    if (EXCELLON_EXTS.has(ext)) return parseExcellon(asText(), name);
    if (CPL_EXTS.has(ext)) return parsePickAndPlace(asText(), name);
    throw new Error(`Unsupported CAD format: .${ext || 'unknown'}`);
  }

  function meshExplodeGroups(scene) {
    const triCount = scene.triParts.length;
    const byShell = !!(scene.triGroups && scene.triGroups.length === triCount);
    const ids = byShell ? scene.triGroups : scene.triParts;
    let count = byShell ? 0 : scene.parts.length;
    for (let i = 0; i < triCount; i++) if (ids[i] + 1 > count) count = ids[i] + 1;
    return { ids, count: Math.max(1, count), byShell };
  }

  function buildMeshData(scene) {
    const triCount = scene.triParts.length;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const tParts = scene.triParts;
    const R = Math.max(1e-4, scene.bounds.radius);
    const quant = 2000 / R;
    const groups = meshExplodeGroups(scene);
    const groupIds = groups.ids;
    const isBrep = (scene.format === 'STEP' || scene.format === 'IGES') && (scene.cadFeatures?.faces?.length > 0);
    const hasSceneEdges = Boolean(scene.edges && scene.edges.length);

    if (!triCount) {
      const edgeVerts: number[] = [], edgeParts: number[] = [], edgeGroups: number[] = [];
      for (const edge of scene.edges || []) {
        const pts = edge.points;
        const eg = groups.byShell ? -1 : edge.part;
        for (let k = 0; k + 1 < pts.length; k++) {
          edgeVerts.push(pts[k][0], pts[k][1], pts[k][2] || 0, pts[k + 1][0], pts[k + 1][1], pts[k + 1][2] || 0);
          edgeParts.push(edge.part, edge.part);
          edgeGroups.push(eg, eg);
        }
      }
      return {
        triCount: 0,
        vNormals: new Float32Array(0),
        vAo: new Float32Array(0),
        vPart: new Float32Array(0),
        triAreas: new Float32Array(0),
        edgePositions: new Float32Array(edgeVerts),
        edgeParts: new Float32Array(edgeParts),
        vGroup: new Float32Array(0),
        edgeGroups: new Float32Array(edgeGroups),
        groupCount: groups.count,
        edgeVertCount: edgeParts.length,
      };
    }

    // Flat TypedArray open-addressed vertex & edge tables (zero string keys, zero Edge JS objects).
    const bMin = scene.bounds.min, bMax = scene.bounds.max;
    const maxAbsQ = Math.max(
      Math.abs(bMin[0]), Math.abs(bMin[1]), Math.abs(bMin[2]),
      Math.abs(bMax[0]), Math.abs(bMax[1]), Math.abs(bMax[2]),
    ) * quant;
    const useInt32Q = Number.isFinite(maxAbsQ) && maxAbsQ < 2000000000;
    const qOffX = useInt32Q ? 0 : Math.round((bMin[0] + bMax[0]) * 0.5 * quant);
    const qOffY = useInt32Q ? 0 : Math.round((bMin[1] + bMax[1]) * 0.5 * quant);
    const qOffZ = useInt32Q ? 0 : Math.round((bMin[2] + bMax[2]) * 0.5 * quant);

    let vHashCap = 16;
    while (vHashCap < triCount * 2) vHashCap <<= 1;
    let vHashMask = vHashCap - 1;
    let vTable = new Int32Array(vHashCap).fill(-1);
    let vDataCap = Math.max(16, (vHashCap * 3) >> 2);
    let vPartKey = new Int32Array(vDataCap);
    let vQx = new Int32Array(vDataCap), vQy = new Int32Array(vDataCap), vQz = new Int32Array(vDataCap);
    let vFirst = new Int32Array(vDataCap), vLast = new Int32Array(vDataCap);
    let vertCount = 0;

    const vNext = new Int32Array(triCount * 3 + 1);
    const triVertIds = new Int32Array(triCount * 3);
    const triAreas = new Float32Array(triCount);

    const growVData = () => {
      vDataCap *= 2;
      const g = (a: Int32Array) => { const n = new Int32Array(vDataCap); n.set(a); return n; };
      vPartKey = g(vPartKey); vQx = g(vQx); vQy = g(vQy); vQz = g(vQz);
      vFirst = g(vFirst); vLast = g(vLast);
    };
    const rehashV = () => {
      vHashCap <<= 1; vHashMask = vHashCap - 1;
      vTable = new Int32Array(vHashCap).fill(-1);
      for (let id = 0; id < vertCount; id++) {
        let h = (Math.imul(vPartKey[id], 16777619) ^ Math.imul(vQx[id], 73856093) ^ Math.imul(vQy[id], 19349663) ^ Math.imul(vQz[id], 83492791)) & vHashMask;
        while (vTable[h] >= 0) h = (h + 1) & vHashMask;
        vTable[h] = id;
      }
    };
    const findVert = (part: number, qx: number, qy: number, qz: number): number => {
      let h = (Math.imul(part, 16777619) ^ Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & vHashMask;
      for (;;) {
        const id = vTable[h];
        if (id < 0) return -1;
        if (vPartKey[id] === part && vQx[id] === qx && vQy[id] === qy && vQz[id] === qz) return id;
        h = (h + 1) & vHashMask;
      }
    };
    const internVert = (part: number, qx: number, qy: number, qz: number, occ: number): number => {
      if (vertCount * 10 >= vHashCap * 7) rehashV();
      let h = (Math.imul(part, 16777619) ^ Math.imul(qx, 73856093) ^ Math.imul(qy, 19349663) ^ Math.imul(qz, 83492791)) & vHashMask;
      for (;;) {
        const id = vTable[h];
        if (id < 0) {
          if (vertCount >= vDataCap) growVData();
          const nid = vertCount++;
          vTable[h] = nid;
          vPartKey[nid] = part; vQx[nid] = qx; vQy[nid] = qy; vQz[nid] = qz;
          vFirst[nid] = occ; vLast[nid] = occ;
          return nid;
        }
        if (vPartKey[id] === part && vQx[id] === qx && vQy[id] === qy && vQz[id] === qz) {
          vNext[vLast[id]] = occ;
          vLast[id] = occ;
          return id;
        }
        h = (h + 1) & vHashMask;
      }
    };

    const needEdgeTable = !isBrep || !hasSceneEdges;
    const emitMeshEdges = !isBrep || !hasSceneEdges;
    let eHashCap = 16;
    if (needEdgeTable) while (eHashCap < triCount * 3) eHashCap <<= 1;
    let eHashMask = eHashCap - 1;
    let eTable = needEdgeTable ? new Int32Array(eHashCap).fill(-1) : new Int32Array(0);
    let eDataCap = needEdgeTable ? Math.max(16, (eHashCap * 3) >> 2) : 0;
    let eU = new Int32Array(eDataCap), eV = new Int32Array(eDataCap), eCorner = new Int32Array(eDataCap);
    let eFlags = new Uint8Array(eDataCap); // bit 0: count === 1, bit 1: crease
    let edgeCount = 0;

    const growEData = () => {
      eDataCap *= 2;
      const g32 = (a: Int32Array) => { const n = new Int32Array(eDataCap); n.set(a); return n; };
      eU = g32(eU); eV = g32(eV); eCorner = g32(eCorner);
      const nf = new Uint8Array(eDataCap); nf.set(eFlags); eFlags = nf;
    };
    const rehashE = () => {
      eHashCap <<= 1; eHashMask = eHashCap - 1;
      eTable = new Int32Array(eHashCap).fill(-1);
      for (let id = 0; id < edgeCount; id++) {
        let h = (Math.imul(eU[id], 73856093) ^ Math.imul(eV[id], 83492791)) & eHashMask;
        while (eTable[h] >= 0) h = (h + 1) & eHashMask;
        eTable[h] = id;
      }
    };
    const addEdge = (a: number, b: number, corner: number, tri: number) => {
      if (a === b) return;
      const u = a < b ? a : b, v = a < b ? b : a;
      if (edgeCount * 10 >= eHashCap * 7) rehashE();
      let h = (Math.imul(u, 73856093) ^ Math.imul(v, 83492791)) & eHashMask;
      for (;;) {
        const id = eTable[h];
        if (id < 0) {
          if (edgeCount >= eDataCap) growEData();
          const nid = edgeCount++;
          eTable[h] = nid;
          eU[nid] = u; eV[nid] = v; eCorner[nid] = corner; eFlags[nid] = 1;
          return;
        }
        if (eU[id] === u && eV[id] === v) {
          const fl = eFlags[id] & ~1;
          if (!(fl & 2)) {
            const o0 = ((eCorner[id] / 3) | 0) * 3, o1 = tri * 3;
            const d = fNorm[o0] * fNorm[o1] + fNorm[o0 + 1] * fNorm[o1 + 1] + fNorm[o0 + 2] * fNorm[o1 + 2];
            eFlags[id] = d < 0.895 ? (fl | 2) : fl;
          } else {
            eFlags[id] = fl;
          }
          return;
        }
        h = (h + 1) & eHashMask;
      }
    };
    const hasEdge = (a: number, b: number): boolean => {
      const u = a < b ? a : b, v = a < b ? b : a;
      let h = (Math.imul(u, 73856093) ^ Math.imul(v, 83492791)) & eHashMask;
      for (;;) {
        const id = eTable[h];
        if (id < 0) return false;
        if (eU[id] === u && eV[id] === v) return true;
        h = (h + 1) & eHashMask;
      }
    };

    for (let i = 0; i < triCount; i++) {
      const p9 = i * 9, t3 = i * 3;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      const crx = uy * vz - uz * vy, cry = uz * vx - ux * vz, crz = ux * vy - uy * vx;
      const area = Math.sqrt(crx * crx + cry * cry + crz * crz) * 0.5;
      triAreas[i] = area > 1e-9 ? area : 1e-9;
      const part = tParts[i];
      const ia = internVert(part, (Math.round(ax * quant) - qOffX) | 0, (Math.round(ay * quant) - qOffY) | 0, (Math.round(az * quant) - qOffZ) | 0, t3 + 1);
      const ib = internVert(part, (Math.round(bx * quant) - qOffX) | 0, (Math.round(by * quant) - qOffY) | 0, (Math.round(bz * quant) - qOffZ) | 0, t3 + 2);
      const ic = internVert(part, (Math.round(cx * quant) - qOffX) | 0, (Math.round(cy * quant) - qOffY) | 0, (Math.round(cz * quant) - qOffZ) | 0, t3 + 3);
      triVertIds[t3] = ia; triVertIds[t3 + 1] = ib; triVertIds[t3 + 2] = ic;
      if (needEdgeTable) {
        addEdge(ia, ib, t3, i);
        addEdge(ib, ic, t3 + 1, i);
        addEdge(ic, ia, t3 + 2, i);
      }
    }

    const vNormals = new Float32Array(triCount * 9);
    const vAo = new Float32Array(triCount * 3);
    const vPart = new Float32Array(triCount * 3);
    const vGroup = new Float32Array(triCount * 3);
    const SMOOTH_COS = 0.82;

    for (let i = 0; i < triCount; i++) {
      const n3 = i * 3;
      const fnx = fNorm[n3], fny = fNorm[n3 + 1], fnz = fNorm[n3 + 2];
      const part = tParts[i];
      const grp = groupIds[i];
      for (let c = 0; c < 3; c++) {
        const j = n3 + c;
        let sx = 0, sy = 0, sz = 0, dotSum = 0, dotCnt = 0;
        for (let m = vFirst[triVertIds[j]]; m !== 0; m = vNext[m]) {
          const k = ((m - 1) / 3) | 0;
          const kn = k * 3;
          const nx = fNorm[kn], ny = fNorm[kn + 1], nz = fNorm[kn + 2];
          const d = fnx * nx + fny * ny + fnz * nz;
          dotSum += d; dotCnt += 1;
          if (d >= SMOOTH_COS) {
            const w = triAreas[k];
            sx += nx * w; sy += ny * w; sz += nz * w;
          }
        }
        const len = Math.sqrt(sx * sx + sy * sy + sz * sz);
        const outN = j * 3;
        if (len > 1e-9) { const inv = 1 / len; vNormals[outN] = sx * inv; vNormals[outN + 1] = sy * inv; vNormals[outN + 2] = sz * inv; }
        else { vNormals[outN] = fnx; vNormals[outN + 1] = fny; vNormals[outN + 2] = fnz; }
        const avgDot = dotCnt > 0 ? dotSum / dotCnt : 1;
        vAo[j] = 0.84 + 0.16 * (avgDot <= 0 ? 0 : avgDot >= 1 ? 1 : avgDot);
        vPart[j] = part;
        vGroup[j] = grp;
      }
    }

    // Two-pass exact-sized TypedArray edge output (no JS edgeVerts.push()).
    const flagMask = isBrep ? 2 : 3;
    let meshEdgeSegs = 0;
    if (emitMeshEdges) {
      for (let e = 0; e < edgeCount; e++) if (eFlags[e] & flagMask) meshEdgeSegs++;
    }
    const extraVerts: number[] = [], extraParts: number[] = [], extraGroups: number[] = [];
    if (hasSceneEdges) {
      for (const edge of scene.edges) {
        const pts = edge.points;
        const eg = groups.byShell ? -1 : edge.part;
        for (let k = 0; k + 1 < pts.length; k++) {
          const ax = pts[k][0], ay = pts[k][1], az = pts[k][2] || 0;
          const bx = pts[k + 1][0], by = pts[k + 1][1], bz = pts[k + 1][2] || 0;
          if (!isBrep) {
            const qax = (Math.round(ax * quant) - qOffX) | 0, qay = (Math.round(ay * quant) - qOffY) | 0, qaz = (Math.round(az * quant) - qOffZ) | 0;
            const qbx = (Math.round(bx * quant) - qOffX) | 0, qby = (Math.round(by * quant) - qOffY) | 0, qbz = (Math.round(bz * quant) - qOffZ) | 0;
            if (qax === qbx && qay === qby && qaz === qbz) continue;
            const va = findVert(edge.part, qax, qay, qaz);
            if (va >= 0) {
              const vb = findVert(edge.part, qbx, qby, qbz);
              if (vb >= 0 && hasEdge(va, vb)) continue;
            }
          }
          extraVerts.push(ax, ay, az, bx, by, bz);
          extraParts.push(edge.part, edge.part);
          extraGroups.push(eg, eg);
        }
      }
    }
    const totalEdgeVerts = meshEdgeSegs * 2 + extraParts.length;
    const edgePositions = new Float32Array(totalEdgeVerts * 3);
    const edgeParts = new Float32Array(totalEdgeVerts);
    const edgeGroups = new Float32Array(totalEdgeVerts);
    let ep = 0, ev = 0;
    if (emitMeshEdges) {
      for (let e = 0; e < edgeCount; e++) {
        if (!(eFlags[e] & flagMask)) continue;
        const corner = eCorner[e];
        const tri = (corner / 3) | 0;
        const loc = corner - tri * 3;
        const base = tri * 9;
        const o1 = base + loc * 3;
        const o2 = base + (loc === 2 ? 0 : (loc + 1) * 3);
        edgePositions[ep] = pos[o1]; edgePositions[ep + 1] = pos[o1 + 1]; edgePositions[ep + 2] = pos[o1 + 2];
        edgePositions[ep + 3] = pos[o2]; edgePositions[ep + 4] = pos[o2 + 1]; edgePositions[ep + 5] = pos[o2 + 2];
        ep += 6;
        const pt = tParts[tri], gr = groupIds[tri];
        edgeParts[ev] = pt; edgeParts[ev + 1] = pt;
        edgeGroups[ev] = gr; edgeGroups[ev + 1] = gr;
        ev += 2;
      }
    }
    if (extraParts.length) {
      edgePositions.set(extraVerts, ep);
      edgeParts.set(extraParts, ev);
      edgeGroups.set(extraGroups, ev);
    }

    return {
      triCount,
      vNormals,
      vAo,
      vPart,
      triAreas,
      edgePositions,
      edgeParts,
      vGroup,
      edgeGroups,
      groupCount: groups.count,
      edgeVertCount: totalEdgeVerts,
    };
  }

  const SCENE_CODEC_TYPES = {
    Float32Array, Float64Array, Int8Array, Int16Array, Int32Array, Uint8Array, Uint16Array, Uint32Array, Uint8ClampedArray,
  };
  function encodeScene(scene) {
    const arrays = [];
    let dataBytes = 0;
    const walk = (value) => {
      if (typeof value === 'number') {
        if (Number.isFinite(value)) return value;
        return { __ccs: 'n', v: Number.isNaN(value) ? 'NaN' : value > 0 ? 'Inf' : '-Inf' };
      }
      if (value === undefined) return { __ccs: 'u' };
      if (value === null || typeof value !== 'object') return typeof value === 'function' || typeof value === 'symbol' ? { __ccs: 'u' } : value;
      if (ArrayBuffer.isView(value)) {
        const type = value.constructor?.name;
        if (!SCENE_CODEC_TYPES[type]) throw new Error(`Scene codec: unsupported ${type}`);
        dataBytes = (dataBytes + 7) & ~7;
        arrays.push({ value, offset: dataBytes });
        const ref = { __ccs: 'ta', t: type, o: dataBytes, n: (value as unknown as ArrayLike<number>).length };
        dataBytes += value.byteLength;
        return ref;
      }
      if (value instanceof Map) return { __ccs: 'map', v: [...value].map(([k, v]) => [walk(k), walk(v)]) };
      if (value instanceof Set) return { __ccs: 'set', v: [...value].map(walk) };
      if (Array.isArray(value)) {
        const out = new Array(value.length);
        for (let i = 0; i < value.length; i++) out[i] = walk(value[i]);
        return out;
      }
      const out = {};
      for (const key of Object.keys(value)) {
        const item = value[key];
        if (item === undefined || typeof item === 'function' || key === '__proto__') continue;
        out[key] = walk(item);
      }
      return out;
    };
    const meta = new TextEncoder().encode(JSON.stringify(walk(scene)));
    const head = 8 + meta.length;
    const dataStart = (head + 7) & ~7;
    const out = new Uint8Array(dataStart + dataBytes);
    out.set([0x43, 0x43, 0x53, 0x31]);
    new DataView(out.buffer).setUint32(4, dataStart - 8, true);
    out.set(meta, 8);
    out.fill(0x20, head, dataStart);
    for (const { value, offset } of arrays) out.set(new Uint8Array(value.buffer, value.byteOffset, value.byteLength), dataStart + offset);
    return out;
  }
  function decodeScene(input) {
    const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
    if (bytes.length < 8 || bytes[0] !== 0x43 || bytes[1] !== 0x43 || bytes[2] !== 0x53 || bytes[3] !== 0x31) throw new Error('Scene codec: bad magic');
    const metaBytes = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true);
    const dataStart = 8 + metaBytes;
    if (dataStart > bytes.length) throw new Error('Scene codec: truncated');
    // Zero-copy views when the payload is 8-aligned in its buffer (a fresh fetch() buffer is); copy otherwise.
    const aligned = (bytes.byteOffset + dataStart) % 8 === 0;
    const data = aligned ? bytes.buffer : bytes.buffer.slice(bytes.byteOffset + dataStart, bytes.byteOffset + bytes.length);
    const base = aligned ? bytes.byteOffset + dataStart : 0;
    const limit = aligned ? bytes.byteOffset + bytes.length : data.byteLength;
    const revive = (value) => {
      if (value === null || typeof value !== 'object') return value;
      if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) value[i] = revive(value[i]);
        return value;
      }
      switch (value.__ccs) {
        case 'n': return value.v === 'NaN' ? NaN : value.v === 'Inf' ? Infinity : -Infinity;
        case 'u': return undefined;
        case 'ta': {
          const Ctor = SCENE_CODEC_TYPES[value.t];
          if (!Ctor || base + value.o + value.n * Ctor.BYTES_PER_ELEMENT > limit) throw new Error('Scene codec: bad array');
          return new Ctor(data, base + value.o, value.n);
        }
        case 'map': return new Map(value.v.map(([k, v]) => [revive(k), revive(v)]));
        case 'set': return new Set(value.v.map(revive));
        default:
          for (const key of Object.keys(value)) value[key] = revive(value[key]);
          return value;
      }
    };
    return revive(JSON.parse(new TextDecoder().decode(bytes.subarray(8, dataStart))));
  }

  // Unified flat TypedArray buildMeshData handles STEP and all other formats at full packed speed.
  function buildMeshDataPackedStep(scene: ClankerCadScene) {
    return buildMeshData(scene);
  }

  const api = {
    CAD_3D_EXTS, CAD_2D_EXTS, CAD_EXTS, GERBER_EXTS, EXCELLON_EXTS, CPL_EXTS,
    SOURCE_PROGRAM_RULES, listCadProgramDefaults, detectSourceProgram, extractStepProgramHints, extractIgesProgramHints,
    detectAutoOrientation, resolveSceneOrientation, resolveSceneFocus,
    isCadExt, formatLabel, inflateRaw,
    parseSTL, parseOBJ, parseOBJStream, parseSTEP, parseIGES, parse3MF, parsePLY, parseSplat, parseSPZ, parseGLTF, poseRig, parseOFF, parseAMF, parseDXF, parseDWG, parseGerber, parseExcellon, parsePickAndPlace, parseCad, finalizeScene, partColor, encodeScene, decodeScene, buildMeshData, buildMeshDataPackedStep,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.cadParsers = api;
})();
