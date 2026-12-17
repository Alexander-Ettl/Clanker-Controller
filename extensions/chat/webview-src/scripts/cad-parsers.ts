(() => {
  'use strict';

  const CAD_3D_EXTS = new Set(['stl', 'obj', 'step', 'stp', 'igs', 'iges', '3mf', 'ply', 'glb', 'gltf', 'off', 'amf', 'blend']);
  const GERBER_EXTS = new Set(['gtl', 'gbl', 'gts', 'gbs', 'gto', 'gbo', 'gko', 'gtp', 'gbp', 'gm1', 'gm2', 'g1', 'g2', 'g3', 'g4', 'gbr']);
  const EXCELLON_EXTS = new Set(['drl', 'xln']);
  const CPL_EXTS = new Set(['pos']);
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

  // Standard AutoCAD ACI (1..255): 1..9 tuned above, 10..249 are 24 hue families x 5 values x 2 saturations, 250..255 grayscale.
  const ACI_GRAYS = ['#333333', '#505050', '#696969', '#828282', '#bebebe', '#ffffff'];
  function resolveAciColor(aci) {
    const idx = Math.abs(aci | 0);
    if (idx < 1 || idx > 255) return null;
    if (ACI_COLORS[idx]) return ACI_COLORS[idx];
    if (idx >= 250) return ACI_GRAYS[idx - 250];
    const hueIdx = Math.floor((idx - 10) / 10); // 0..23 -> 0..345 deg
    const sub = (idx - 10) % 10;
    const valRow = Math.floor(sub / 2); // 0..4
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

  // Standard 3D orientation library covering the 65 most widely used CAD, CAM, slicer, BIM/AEC,
  // DCC/sculpting, game-engine, photogrammetry, and ECAD programs in 2026, ordered specific -> generic.
  // Each defaultUpAxis is verified against official 2025/2026 documentation (and empirical CLI probes
  // for installed tools such as Blender 5.0.1 and SolidCraft 0.52.0).
  // GLB/glTF exports are pre-rotated from glTF Y-up to Z-up inside parseGLTF; formatUpAxis captures
  // format-specific exporter defaults (e.g. Blender's Wavefront OBJ exporter defaults to Y-up).
  const SOURCE_PROGRAM_RULES = [
    // --- Mechanical & Parametric CAD ---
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

    // --- CAM, CNC & 3D Printing Slicers ---
    { id: 'bambu-studio', label: 'Bambu Studio', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:bambu\s*studio|bambustudio|bambu\s*lab)\b/i },
    { id: 'orcaslicer', label: 'OrcaSlicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:orca\s*slicer|orcaslicer)\b/i },
    { id: 'prusaslicer', label: 'PrusaSlicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:prusa\s*slicer|prusaslicer|slic3r|superslicer)\b/i },
    { id: 'cura', label: 'UltiMaker Cura', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (build plate XY)', re: /\b(?:ultimaker|cura)\b/i },
    { id: 'chitubox', label: 'CHITUBOX', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (MSLA build plate)', re: /\bchitubox\b/i },
    { id: 'lychee-slicer', label: 'Lychee Slicer', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (resin/FDM build plate)', re: /\b(?:lychee\s*slicer|lycheeslicer|mango\s*3d)\b/i },
    { id: 'stepcraft', label: 'Stepcraft', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (CNC spindle Z)', re: /\b(?:stepcraft|uccnc|winpc-?nc)\b/i },
    { id: 'mastercam', label: 'Mastercam', category: 'CAM & Slicers', defaultUpAxis: 'z', note: 'Z-up (CNC WCS spindle Z)', re: /\bmastercam\b/i },

    // --- BIM & Architecture (AEC) ---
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

    // --- 3D Modeling, Animation & Sculpting (DCC) ---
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

    // --- Game Engines, Rendering & Photogrammetry ---
    { id: 'unreal', label: 'Unreal Engine', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (left-handed, +X forward)', re: /\b(?:unreal\s+engine|epic\s+games\s+unreal|\bue[45]\b)\b/i },
    { id: 'unity', label: 'Unity', category: 'Game & Rendering', defaultUpAxis: 'y', note: 'Y-up (left-handed, +Z forward)', re: /\b(?:unity\s*3d|unity\s+technologies|\bunity\b)\b/i },
    { id: 'godot', label: 'Godot', category: 'Game & Rendering', defaultUpAxis: 'y', note: 'Y-up (right-handed, -Z forward)', re: /\bgodot(?:\s+engine)?\b/i },
    { id: 'keyshot', label: 'KeyShot', category: 'Game & Rendering', defaultUpAxis: 'y', exts: ['bip', 'ksp'], note: 'Y-up', re: /\b(?:luxion\s+keyshot|keyshot)\b/i },
    { id: 'marmoset', label: 'Marmoset Toolbag', category: 'Game & Rendering', defaultUpAxis: 'y', note: 'Y-up', re: /\bmarmoset(?:\s+toolbag)?\b/i },
    { id: 'twinmotion', label: 'Twinmotion', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up', re: /\btwinmotion\b/i },
    { id: 'lumion', label: 'Lumion', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up', re: /\blumion\b/i },
    { id: 'metashape', label: 'Agisoft Metashape', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (GIS/photogrammetry elevation)', re: /\b(?:agisoft|metashape|photoscan)\b/i },
    { id: 'realitycapture', label: 'RealityCapture', category: 'Game & Rendering', defaultUpAxis: 'z', note: 'Z-up (photogrammetry / laser scan)', re: /\b(?:realitycapture|capturing\s+reality)\b/i },

    // --- ECAD 3D & Scientific / Kernel Fallbacks ---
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

    // If single part has multiple disconnected shells (triGroups), track per-shell min bounds for coplanarity.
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

    // Collect multi-body min planes (parts or disconnected shells).
    const bodyMins = [];
    if ((scene.parts?.length || 0) >= 2) {
      for (const p of scene.parts) {
        if (p?.triCount > 0 && p.bounds?.min) bodyMins.push(p.bounds.min);
      }
    } else if (shellMins && shellMins.size >= 2) {
      for (const sm of shellMins.values()) bodyMins.push(sm);
    }

    // Origin ground alignment exclusivity check.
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

  /**
   * Resolves the best orientation for a 3D scene using:
   *  1. Per-program user-saved orientation in programOrientations (highest priority, overwrites defaults)
   *  2. Built-in documented standard orientation for the detected CAD/3D program (library default)
   *  3. Algorithmic geometry auto-orientation (when the source program is unknown and autoOrient !== false)
   *  4. Global defaultUpAxis
   */
  function resolveSceneOrientation(scene, { programOrientations = null, defaultUpAxis = 'z', autoOrient = true, sourceHint = '', name = '' } = {}) {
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
      const clusters = []; // { sig, color }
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

  function finalizeScene({ mode, format, unit = 'mm', parts, triList, indexedMeshes, triFacesList, triGroupsList, edges, texts, fills, points, previewImage, note, version, cadFeatures, assemblyTree, sourceProgram }: Record<string, any>) {
    const triCount = indexedMeshes ? indexedMeshes.reduce((n, mesh: ClankerOcctMesh) => n + Math.floor(mesh.index.array.length / 3), 0) : Math.floor((triList?.length || 0) / 10);
    const positions = new Float32Array(triCount * 9);
    const normals = new Float32Array(triCount * 3);
    const triParts = new Int32Array(triCount);
    const triFaces = new Int32Array(triCount).fill(-1);
    const sceneBounds = emptyBounds();
    const partBounds = parts.map(() => emptyBounds());
    for (const p of parts) { p.triCount = 0; p.edgeCount = 0; p.textCount = 0; p.fillCount = 0; p.pointCount = 0; }

    if (indexedMeshes) {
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
        const pb = partBounds[pIdx];
        for (let j = 0; j < tc; j++, i++) {
          const k = j * 3, a = ix[k] * 3, b = ix[k + 1] * 3, c = ix[k + 2] * 3;
          const ax = ps[a], ay = ps[a + 1], az = ps[a + 2], bx = ps[b], by = ps[b + 1], bz = ps[b + 2], cx = ps[c], cy = ps[c + 1], cz = ps[c + 2];
          const p9 = i * 9;
          positions[p9] = ax;
          positions[p9 + 1] = ay;
          positions[p9 + 2] = az;
          positions[p9 + 3] = bx;
          positions[p9 + 4] = by;
          positions[p9 + 5] = bz;
          positions[p9 + 6] = cx;
          positions[p9 + 7] = cy;
          positions[p9 + 8] = cz;
          const [nx, ny, nz] = faceNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
          const n3 = i * 3;
          normals[n3] = nx;
          normals[n3 + 1] = ny;
          normals[n3 + 2] = nz;
          triParts[i] = pIdx;
          parts[pIdx].triCount += 1;
          expandBounds(pb, ax, ay, az);
          expandBounds(pb, bx, by, bz);
          expandBounds(pb, cx, cy, cz);
        }
        if (Number.isFinite(pb.min[0])) {
          expandBounds(sceneBounds, pb.min[0], pb.min[1], pb.min[2]);
          expandBounds(sceneBounds, pb.max[0], pb.max[1], pb.max[2]);
        }
      }
    } else {
    for (let i = 0; i < triCount; i++) {
      const o = i * 10;
      const ax = triList[o], ay = triList[o + 1], az = triList[o + 2];
      const bx = triList[o + 3], by = triList[o + 4], bz = triList[o + 5];
      const cx = triList[o + 6], cy = triList[o + 7], cz = triList[o + 8];
      const pIdx = Math.max(0, Math.min(parts.length - 1, triList[o + 9] | 0));
      const p9 = i * 9;
      positions[p9] = ax; positions[p9 + 1] = ay; positions[p9 + 2] = az;
      positions[p9 + 3] = bx; positions[p9 + 4] = by; positions[p9 + 5] = bz;
      positions[p9 + 6] = cx; positions[p9 + 7] = cy; positions[p9 + 8] = cz;
      const [nx, ny, nz] = faceNormal(ax, ay, az, bx, by, bz, cx, cy, cz);
      const n3 = i * 3;
      normals[n3] = nx; normals[n3 + 1] = ny; normals[n3 + 2] = nz;
      triParts[i] = pIdx;
      if (triFacesList && i < triFacesList.length) triFaces[i] = triFacesList[i];
      parts[pIdx].triCount += 1;
      expandBounds(sceneBounds, ax, ay, az);
      expandBounds(sceneBounds, bx, by, bz);
      expandBounds(sceneBounds, cx, cy, cz);
      expandBounds(partBounds[pIdx], ax, ay, az);
      expandBounds(partBounds[pIdx], bx, by, bz);
      expandBounds(partBounds[pIdx], cx, cy, cz);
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
          bounds: finalizeBounds(partBounds[idx]),
        });
      }
    });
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
    // Remap or infer hierarchical assembly tree (subassemblies -> child subassemblies / parts).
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
    // Explode groups: disconnected shells of a single-body mesh (e.g. an STL assembly) move independently.
    let triGroups = null;
    if (triGroupsList && triGroupsList.length >= triCount && triCount > 0) {
      triGroups = Int32Array.from(triGroupsList.subarray ? triGroupsList.subarray(0, triCount) : triGroupsList.slice(0, triCount));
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
      },
    };
  }

  // Union-find over exactly shared vertices: one group per connected shell, numbered by first appearance.
  function stlShellGroups(triList) {
    const triCount = Math.floor(triList.length / 10);
    if (triCount < 2) return null;
    const parent = new Int32Array(triCount);
    for (let i = 0; i < triCount; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    let cap = 1;
    while (cap < triCount * 6) cap <<= 1;
    const mask = cap - 1;
    const keys = new Uint32Array(cap * 3);
    const owner = new Int32Array(cap).fill(-1);
    const f32 = new Float32Array(3);
    const bits = new Uint32Array(f32.buffer);
    for (let i = 0; i < triCount; i++) {
      for (let v = 0; v < 3; v++) {
        const o = i * 10 + v * 3;
        f32[0] = triList[o] || 0; f32[1] = triList[o + 1] || 0; f32[2] = triList[o + 2] || 0;
        const bx = bits[0], by = bits[1], bz = bits[2];
        let h = (Math.imul(bx, 73856093) ^ Math.imul(by, 19349663) ^ Math.imul(bz, 83492791)) & mask;
        for (;;) {
          const other = owner[h];
          if (other < 0) {
            owner[h] = i; keys[h * 3] = bx; keys[h * 3 + 1] = by; keys[h * 3 + 2] = bz;
            break;
          }
          if (keys[h * 3] === bx && keys[h * 3 + 1] === by && keys[h * 3 + 2] === bz) {
            const a = find(other), b = find(i);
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
      const r = find(i);
      if (ids[r] < 0) ids[r] = next++;
      groups[i] = ids[r];
    }
    return groups;
  }

  function segmentSingleStlMesh(triList) {
    const triCount = Math.floor(triList.length / 10);
    if (triCount < 6) return [{ id: 'stl-solid', name: 'Solid', color: partColor(0) }];
    const regionDefs = [
      { id: 'top', name: 'Top (+Z)', color: '#7aa2f7' },
      { id: 'bottom', name: 'Bottom (-Z)', color: '#73daca' },
      { id: 'front', name: 'Front (+Y)', color: '#9ece6a' },
      { id: 'back', name: 'Back (-Y)', color: '#e0af68' },
      { id: 'right', name: 'Right (+X)', color: '#bb9af7' },
      { id: 'left', name: 'Left (-X)', color: '#7dcfff' },
    ];
    for (let i = 0; i < triCount; i++) {
      const o = i * 10;
      const [nx, ny, nz] = faceNormal(
        triList[o], triList[o + 1], triList[o + 2],
        triList[o + 3], triList[o + 4], triList[o + 5],
        triList[o + 6], triList[o + 7], triList[o + 8],
      );
      const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      let idx = 0;
      if (az >= ax && az >= ay) idx = nz >= 0 ? 0 : 1;
      else if (ay >= ax) idx = ny >= 0 ? 2 : 3;
      else idx = nx >= 0 ? 4 : 5;
      triList[o + 9] = idx;
    }
    return regionDefs;
  }

  // ---------- Synchronous RFC 1951 Inflate + Minimal ZIP Reader (for 3MF) ----------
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
    let pos = 0, bitBuf = 0, bitCnt = 0;
    const need = (n) => { while (bitCnt < n && pos < src.length) { bitBuf |= src[pos++] << bitCnt; bitCnt += 8; } };
    const bits = (n) => { if (!n) return 0; need(n); const v = bitBuf & ((1 << n) - 1); bitBuf >>>= n; bitCnt -= n; return v; };
    const decode = (h) => {
      need(h.maxBits);
      const e = h.table[bitBuf & ((1 << h.maxBits) - 1)];
      if (e < 0) throw new Error('Invalid deflate stream');
      const len = e & 31;
      bitBuf >>>= len;
      bitCnt -= len;
      return e >>> 5;
    };

    let out = new Uint8Array(Math.max(256, expectedSize || src.length * 3));
    let outLen = 0;
    const grow = (extra) => {
      if (outLen + extra <= out.length) return;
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
        bitBuf = 0; bitCnt = 0;
        if (pos + 4 > src.length) throw new Error('Truncated stored block');
        const len = src[pos] | (src[pos + 1] << 8);
        pos += 4;
        grow(len);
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
        while (true) {
          const sym = decode(litH);
          if (sym < 256) {
            grow(1);
            out[outLen++] = sym;
          } else if (sym === 256) {
            break;
          } else {
            const li = sym - 257;
            const len = LEN_BASE[li] + bits(LEN_EXT[li]);
            const di = decode(distH);
            const dist = DIST_BASE[di] + bits(DIST_EXT[di]);
            grow(len);
            for (let k = 0; k < len; k++) {
              out[outLen] = out[outLen - dist];
              outLen += 1;
            }
          }
        }
      } else {
        throw new Error('Invalid deflate block type');
      }
    }
    return out.subarray(0, outLen);
  }

  function unzipEntries(bytes) {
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
      // ZIP64 (Bambu Studio / PrusaSlicer exports): real count and directory offset sit in the zip64 end record.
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
        if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff) {
          // The zip64 extra field carries only the values whose 32-bit slot is 0xFFFFFFFF, in this fixed order.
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
        if (method === 0) files.set(entryName.toLowerCase(), raw);
        else if (method === 8) files.set(entryName.toLowerCase(), inflateRaw(raw, uncompSize));
      }
    }
    return files;
  }

  // ---------- Cox-de Boor NURBS Curve & Surface Evaluators (shared by STEP & IGES) ----------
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

  // ---------- 3D Polygon Triangulation (with Inner Hole Bridging) ----------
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

    // Cast a +X ray from the hole's rightmost vertex M to find the closest outer edge intersection I.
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
        if (area2(prev, v, next) >= -eps) continue; // only reflex vertices can block M->P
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

  // ---------- STL ----------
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

    const triList = [];
    let parts = [];
    let triGroupsList = null;
    const stlHints = [];

    if (isBinary) {
      const headerText = new TextDecoder().decode(bytes.subarray(0, Math.min(80, bytes.byteLength))).replace(/[^\x20-\x7e]+/g, ' ').trim();
      if (headerText) stlHints.push(headerText);
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const count = Math.min(dv.getUint32(80, true), Math.floor((bytes.byteLength - 84) / 50));
      for (let i = 0; i < count; i++) {
        const off = 84 + i * 50;
        const ax = dv.getFloat32(off + 12, true), ay = dv.getFloat32(off + 16, true), az = dv.getFloat32(off + 20, true);
        const bx = dv.getFloat32(off + 24, true), by = dv.getFloat32(off + 28, true), bz = dv.getFloat32(off + 32, true);
        const cx = dv.getFloat32(off + 36, true), cy = dv.getFloat32(off + 40, true), cz = dv.getFloat32(off + 44, true);
        triList.push(ax, ay, az, bx, by, bz, cx, cy, cz, 0);
      }
      parts = segmentSingleStlMesh(triList);
      triGroupsList = stlShellGroups(triList);
    } else {
      const text = new TextDecoder().decode(bytes);
      const lines = text.split(/\r?\n/);
      let currentPart = -1;
      let verts = [];
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        if (/^solid\b/i.test(line)) {
          const rawHeader = line.slice(5).trim();
          if (rawHeader && stlHints.length < 4) stlHints.push(rawHeader);
          const solidName = rawHeader || `Solid ${parts.length + 1}`;
          currentPart = parts.length;
          parts.push({ id: `solid-${currentPart + 1}`, name: solidName, color: '' });
        } else if (/^vertex\s+/i.test(line)) {
          const vals = line.split(/\s+/);
          if (vals.length >= 4) {
            verts.push([Number(vals[1]), Number(vals[2]), Number(vals[3])]);
            if (verts.length === 3) {
              if (currentPart < 0) {
                currentPart = 0;
                parts.push({ id: 'solid-1', name: name.replace(/\.[^.]+$/, '') || 'Solid', color: partColor(0) });
              }
              triList.push(
                verts[0][0], verts[0][1], verts[0][2],
                verts[1][0], verts[1][1], verts[1][2],
                verts[2][0], verts[2][1], verts[2][2],
                currentPart,
              );
              verts = [];
            }
          }
        } else if (/^endfacet\b/i.test(line)) {
          verts = [];
        }
      }
      if (parts.length <= 1) {
        parts = segmentSingleStlMesh(triList);
        triGroupsList = stlShellGroups(triList);
      }
    }

    const sourceProgram = detectSourceProgram(stlHints, { name, format: 'STL' });
    return finalizeScene({ mode: '3d', format: 'STL', parts, triList, triGroupsList, sourceProgram });
  }

  // ---------- OBJ ----------
  function objReader(name) {
    const verts = [];
    const triList = [];
    const edges = [];
    const parts = [];
    const partByName = new Map();
    const keyshotGroups = new Map();
    const objHints = [];
    let keyshot = false;
    const ensurePart = (label) => {
      const clean = (label || '').trim() || 'Default';
      if (partByName.has(clean)) return partByName.get(clean);
      const idx = parts.length;
      parts.push({ id: `obj-${idx + 1}`, name: clean, color: '' });
      partByName.set(clean, idx);
      return idx;
    };
    let currentPart = -1;
    const point = (token) => {
      const index = parseInt(token, 10);
      if (!Number.isFinite(index) || !index) return null;
      const offset = index < 0 ? verts.length + index * 3 : (index - 1) * 3;
      return offset >= 0 && offset < verts.length ? [verts[offset], verts[offset + 1], verts[offset + 2]] : null;
    };
    const read = (raw) => {
      if (/^# OBJ Export by Luxion KeyShot\b/.test(raw)) keyshot = true;
      if (objHints.length < 24 && raw.trimStart().startsWith('#')) {
        const comment = raw.trimStart().replace(/^#+\s*/, '').trim();
        if (comment) objHints.push(comment);
      }
      const line = raw.replace(/#.*$/, '').trim();
      if (!/^(?:v|o|g|usemtl|f|l)\s/.test(line)) return;
      const tokens = line.split(/\s+/);
      const head = tokens[0];
      if (head === 'v' && tokens.length >= 4) {
        verts.push(Number(tokens[1]), Number(tokens[2]), Number(tokens[3]));
      } else if (head === 'o' || head === 'g' || head === 'usemtl') {
        if (head === 'usemtl' && currentPart >= 0) {
          const keyshotColor = /^color:(\d+):(\d+):(\d+)$/.exec(tokens[1]);
          if (keyshotColor) { parts[currentPart].color = rgbHex(Number(keyshotColor[1]), Number(keyshotColor[2]), Number(keyshotColor[3])); return; }
          if (parts.length > 1) return;
        }
        let label = tokens.slice(1).join(' ') || `Part ${parts.length + 1}`;
        if (keyshot && head === 'g') {
          const count = (keyshotGroups.get(label) || 0) + 1;
          keyshotGroups.set(label, count);
          if (count > 1) label += ` ${count}`;
        }
        currentPart = ensurePart(label);
      } else if (head === 'f' && tokens.length >= 4) {
        if (currentPart < 0) currentPart = ensurePart(name.replace(/\.[^.]+$/, '') || 'Mesh');
        const poly = [];
        for (let i = 1; i < tokens.length; i++) {
          const v = point(tokens[i]);
          if (v) poly.push(v);
        }
        if (poly.length === 3) {
          triList.push(poly[0][0], poly[0][1], poly[0][2], poly[1][0], poly[1][1], poly[1][2], poly[2][0], poly[2][1], poly[2][2], currentPart);
        } else if (poly.length === 4) {
          triList.push(poly[0][0], poly[0][1], poly[0][2], poly[1][0], poly[1][1], poly[1][2], poly[2][0], poly[2][1], poly[2][2], currentPart);
          triList.push(poly[0][0], poly[0][1], poly[0][2], poly[2][0], poly[2][1], poly[2][2], poly[3][0], poly[3][1], poly[3][2], currentPart);
        } else if (poly.length > 4) {
          for (const [a, b, c] of triangulatePolygon3D(poly)) {
            triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], currentPart);
          }
        }
      } else if (head === 'l' && tokens.length >= 3) {
        if (currentPart < 0) currentPart = ensurePart('Wireframe');
        const pts = [];
        for (let i = 1; i < tokens.length; i++) {
          const v = point(tokens[i]);
          if (v) pts.push(v);
        }
        if (pts.length >= 2) edges.push({ part: currentPart, points: pts });
      }
    };
    return { read, finish() {
      verts.length = 0;
      if (parts.length <= 1 && triList.length >= 60) parts.splice(0, parts.length, ...segmentSingleStlMesh(triList));
      const sourceProgram = detectSourceProgram(objHints, { name, format: 'OBJ' });
      return finalizeScene({ mode: '3d', format: 'OBJ', parts, triList, edges, sourceProgram });
    } };
  }

  function parseOBJ(text, name = 'model.obj') {
    const obj = objReader(name);
    for (const line of String(text || '').split(/\r?\n/)) obj.read(line);
    return obj.finish();
  }

  async function parseOBJStream(stream, name) {
    const obj = objReader(name);
    let tail = '';
    for await (const chunk of stream.pipeThrough(new TextDecoderStream())) {
      const lines = (tail + chunk).split('\n');
      tail = lines.pop();
      for (const line of lines) obj.read(line);
    }
    obj.read(tail);
    return obj.finish();
  }

  // ---------- 3MF (Bambu Studio / PrusaSlicer native archive) ----------
  function parse3MF(input, name = 'model.3mf') {
    const bytes = input instanceof Uint8Array ? input : new TextEncoder().encode(String(input || ''));
    const dec = new TextDecoder();
    const files = bytes[0] === 0x50 && bytes[1] === 0x4b ? unzipEntries(bytes) : new Map([['3d/3dmodel.model', bytes]]);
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
        } catch { /* ignore unreadable 3MF metadata */ }
      }
    }

    const attr = (tag, key) => {
      const m = new RegExp(`(?:^|\\s)${key}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag);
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
    const applyMat34 = (p, m) => m
      ? [p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9], p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10], p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11]]
      : p;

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

      const objRe = /<object\b([^>]*)>([\s\S]*?)<\/object>/gi;
      let om;
      while ((om = objRe.exec(xml))) {
        const attrs = om[1], body = om[2];
        const id = attr(attrs, 'id');
        if (!id) continue;
        const objName = attr(attrs, 'name') || `Object ${id}`;
        const pid = attr(attrs, 'pid');
        const pindex = Number(attr(attrs, 'pindex') || 0);
        const verts = [];
        const vRe = /<vertex\b([^>]*)\/?>/gi;
        let vm;
        while ((vm = vRe.exec(body))) {
          verts.push([Number(attr(vm[1], 'x')), Number(attr(vm[1], 'y')), Number(attr(vm[1], 'z'))]);
        }
        const tris = [];
        const tRe = /<triangle\b([^>]*)\/?>/gi;
        let tm;
        while ((tm = tRe.exec(body))) {
          const v1 = parseInt(attr(tm[1], 'v1'), 10);
          const v2 = parseInt(attr(tm[1], 'v2'), 10);
          const v3 = parseInt(attr(tm[1], 'v3'), 10);
          if (Number.isFinite(v1) && Number.isFinite(v2) && Number.isFinite(v3)) tris.push([v1, v2, v3]);
        }
        const comps = [];
        const cRe = /<component\b([^>]*)\/?>/gi;
        let cm;
        while ((cm = cRe.exec(body))) {
          const cid = attr(cm[1], 'objectid');
          const cpath = (attr(cm[1], 'p:path') || attr(cm[1], 'path') || mPath).replace(/^\/+/, '').toLowerCase();
          comps.push({ key: `${cpath}:${cid}`, transform: parseMat34(attr(cm[1], 'transform')) });
        }
        const colList = pid ? colorGroups.get(`${mPath}:${pid}`) : null;
        objects.set(`${mPath}:${id}`, { id, name: objName, color: colList?.[pindex] || '', verts, tris, comps });
      }

      const bMatch = /<build\b[^>]*>([\s\S]*?)<\/build>/i.exec(xml);
      if (bMatch) {
        const iRe = /<item\b([^>]*)\/?>/gi;
        let im;
        while ((im = iRe.exec(bMatch[1]))) {
          const oid = attr(im[1], 'objectid');
          if (oid) buildItems.push({ key: `${mPath}:${oid}`, transform: parseMat34(attr(im[1], 'transform')) });
        }
      }
    }

    const parts = [];
    const triList = [];
    const assemblyTree = [];
    const emitObject = (key, xform, fallbackName, depth = 0) => {
      if (depth > 8) return [];
      const obj = objects.get(key);
      if (!obj) return [];
      const localNodes = [];
      if (obj.tris.length && obj.verts.length) {
        const pIdx = parts.length;
        parts.push({ id: `3mf-${pIdx + 1}`, name: obj.name || fallbackName || `Part ${pIdx + 1}`, color: obj.color || '', protoKey: `3mf:${key}` });
        for (const [i0, i1, i2] of obj.tris) {
          const a = obj.verts[i0], b = obj.verts[i1], c = obj.verts[i2];
          if (!a || !b || !c) continue;
          const pa = applyMat34(a, xform), pb = applyMat34(b, xform), pc = applyMat34(c, xform);
          triList.push(pa[0], pa[1], pa[2], pb[0], pb[1], pb[2], pc[0], pc[1], pc[2], pIdx);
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
        childNodes.push(...emitObject(comp.key, combined, obj.name, depth + 1));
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
    return finalizeScene({ mode: '3d', format: '3MF', unit, parts, triList, assemblyTree, sourceProgram });
  }

  // ---------- PLY (ASCII + Binary LE/BE) ----------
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

    const verts = [];
    const triList = [];
    const parts = [{ id: 'ply-1', name: name.replace(/\.[^.]+$/, '') || 'Mesh', color: partColor(0) }];

    if (format === 'ascii') {
      const lines = dec.decode(bytes.subarray(bodyByteOffset)).split(/\r?\n/).filter((l) => l.trim());
      let li = 0;
      for (const el of elements) {
        if (el.name === 'vertex') {
          const xi = el.props.findIndex((p) => p.name === 'x');
          const yi = el.props.findIndex((p) => p.name === 'y');
          const zi = el.props.findIndex((p) => p.name === 'z');
          for (let i = 0; i < el.count && li < lines.length; i++, li++) {
            const vals = lines[li].trim().split(/\s+/).map(Number);
            verts.push([vals[xi >= 0 ? xi : 0] || 0, vals[yi >= 0 ? yi : 1] || 0, vals[zi >= 0 ? zi : 2] || 0]);
          }
        } else if (el.name === 'face') {
          for (let i = 0; i < el.count && li < lines.length; i++, li++) {
            const vals = lines[li].trim().split(/\s+/).map(Number);
            const n = vals[0] | 0;
            for (let k = 1; k + 1 < n; k++) {
              const a = verts[vals[1]], b = verts[vals[1 + k]], c = verts[vals[2 + k]];
              if (a && b && c) triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], 0);
            }
          }
        } else {
          li += el.count;
        }
      }
    } else {
      const le = format !== 'binary_big_endian';
      const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let off = bodyByteOffset;
      const readVal = (type) => {
        if (type === 'char' || type === 'int8') return dv.getInt8(off++);
        if (type === 'uchar' || type === 'uint8') return dv.getUint8(off++);
        if (type === 'short' || type === 'int16') { const v = dv.getInt16(off, le); off += 2; return v; }
        if (type === 'ushort' || type === 'uint16') { const v = dv.getUint16(off, le); off += 2; return v; }
        if (type === 'int' || type === 'int32') { const v = dv.getInt32(off, le); off += 4; return v; }
        if (type === 'uint' || type === 'uint32') { const v = dv.getUint32(off, le); off += 4; return v; }
        if (type === 'double' || type === 'float64') { const v = dv.getFloat64(off, le); off += 8; return v; }
        const v = dv.getFloat32(off, le); off += 4; return v;
      };
      for (const el of elements) {
        for (let i = 0; i < el.count && off < bytes.length; i++) {
          let x = 0, y = 0, z = 0;
          let indices = null;
          for (const p of el.props) {
            if (p.list) {
              const cnt = readVal(p.countType);
              const list = [];
              for (let k = 0; k < cnt; k++) list.push(readVal(p.itemType));
              if (el.name === 'face' && (p.name === 'vertex_indices' || p.name === 'vertex_index' || !indices)) indices = list;
            } else {
              const v = readVal(p.type);
              if (el.name === 'vertex') {
                if (p.name === 'x') x = v;
                else if (p.name === 'y') y = v;
                else if (p.name === 'z') z = v;
              }
            }
          }
          if (el.name === 'vertex') verts.push([x, y, z]);
          else if (el.name === 'face' && indices && indices.length >= 3) {
            for (let k = 1; k + 1 < indices.length; k++) {
              const a = verts[indices[0]], b = verts[indices[k]], c = verts[indices[k + 1]];
              if (a && b && c) triList.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], 0);
            }
          }
        }
      }
    }

    const sourceProgram = detectSourceProgram(plyHints, { name, format: 'PLY' });
    return finalizeScene({ mode: '3d', format: 'PLY', parts, triList, sourceProgram });
  }

  // ---------- glTF 2.0 / GLB ----------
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
      const compCounts = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 };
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

    const parts = [];
    const triChunks = []; // one preallocated Float64Array per primitive, joined once at the end
    // glTF is Y-up; rotate +90deg around X so CAD Z-up matches standard view presets: (x, y, z) -> (x, -z, y).
    const worldCache = new Map(); // POSITION accessor + node matrix -> transformed Z-up vertices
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

    const emitMesh = (meshIdx, worldMat, label) => {
      const mesh = json.meshes?.[meshIdx];
      if (!mesh) return;
      for (let pi = 0; pi < (mesh.primitives || []).length; pi++) {
        const prim = mesh.primitives[pi];
        if (prim.mode != null && prim.mode !== 4) continue;
        const pos = readAccessor(prim.attributes?.POSITION);
        if (!pos) continue;
        const idx = prim.indices != null ? readAccessor(prim.indices) : null;
        const mat = prim.material != null ? json.materials?.[prim.material] : null;
        const cf = mat?.pbrMetallicRoughness?.baseColorFactor;
        const col = Array.isArray(cf) && cf.length >= 3 ? rgbHex(cf[0] * 255, cf[1] * 255, cf[2] * 255) : '';
        const pIdx = parts.length;
        parts.push({ id: `gltf-${pIdx + 1}`, name: mesh.name || label || `Mesh ${pIdx + 1}`, color: col, protoKey: `gltf:${meshIdx}:${pi}` });
        // Transform each vertex once (indexed meshes reuse a vertex ~6x), then copy triangles out.
        const w = worldPositions(prim.attributes.POSITION, pos, worldMat);
        const id = idx?.data;
        const nTris = Math.floor((idx ? idx.count : pos.count) / 3);
        const chunk = new Float64Array(nTris * 10);
        for (let t = 0; t < nTris; t++) {
          const a = (id ? id[t * 3] : t * 3) * 3;
          const b = (id ? id[t * 3 + 1] : t * 3 + 1) * 3;
          const c = (id ? id[t * 3 + 2] : t * 3 + 2) * 3;
          const o = t * 10;
          chunk[o] = w[a]; chunk[o + 1] = w[a + 1]; chunk[o + 2] = w[a + 2];
          chunk[o + 3] = w[b]; chunk[o + 4] = w[b + 1]; chunk[o + 5] = w[b + 2];
          chunk[o + 6] = w[c]; chunk[o + 7] = w[c + 1]; chunk[o + 8] = w[c + 2];
          chunk[o + 9] = pIdx;
        }
        triChunks.push(chunk);
      }
    };

    const ident = Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
    const assemblyTree = [];
    const visit = (nodeIdx, parentMat) => {
      const node = json.nodes?.[nodeIdx];
      if (!node) return [];
      const world = mat4Mul(parentMat, mat4FromNode(node));
      const before = parts.length;
      if (node.mesh != null) emitMesh(node.mesh, world, node.name || '');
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

    const triList = new Float64Array(triChunks.reduce((n, c) => n + c.length, 0));
    let triOff = 0;
    for (const c of triChunks) { triList.set(c, triOff); triOff += c.length; }
    const fmt = isGlb ? 'GLB' : 'GLTF';
    const sourceProgram = detectSourceProgram([json.asset?.generator, json.asset?.copyright], { name, format: fmt });
    return finalizeScene({ mode: '3d', format: fmt, unit: 'm', parts, triList, assemblyTree, sourceProgram });
  }

  // ---------- OFF ----------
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

  // ---------- AMF ----------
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

  // ---------- STEP (ISO 10303-21 with Complex Entities, Analytic Surfaces, NURBS & Exact Features) ----------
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

    // Parse both simple `#1 = TYPE(...);` and complex `#1 = ( TYPE1(...) TYPE2(...) );` statements.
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
        // STEP control grids are ordered [u][v]; transpose to [v][u] for evalNurbsSurface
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

    // Keep only crisp crease edges; drop smooth G1 tangent fillet seams.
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

  // ---------- IGES (Full NURBS, Surfaces of Revolution, Tabulated Cylinders, Trimmed Surfaces & Features) ----------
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

  // ---------- DXF ----------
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

  // DXF Arbitrary Axis Algorithm: convert OCS point into WCS given extrusion vector (210, 220, 230).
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
    // Ax = normalize((useY ? Y : Z) x N)
    let ax = useY ? zz : -zy;
    let ay = useY ? 0 : zx;
    let az = useY ? -zx : 0;
    const aLen = Math.hypot(ax, ay, az) || 1;
    ax /= aLen; ay /= aLen; az /= aLen;
    // Ay = N x Ax
    const bx = zy * az - zz * ay;
    const by = zz * ax - zx * az;
    const bz = zx * ay - zy * ax;
    return (p) => {
      const x = p[0], y = p[1], z = p[2] || 0;
      return [x * ax + y * bx + z * zx, x * ay + y * by + z * zy, x * az + y * bz + z * zz];
    };
  }

  // 3x4 row-major affine matrix helpers for composing nested INSERT transforms.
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
      // Minor axis = (extr x major) * ratio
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
          // Polyline boundary loop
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
          // Edge boundary loop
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
        // Advance past source boundary object handles (97 / 330)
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
        // DXF SOLID vertices follow bowtie/Z order: perimeter is A -> B -> D -> C.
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
          // Convert DXF dash/gap lengths into normalized screen-friendly pattern ratios.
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
        // Consume ATTRIB entities following an INSERT with entities-follow flag (66 = 1).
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

  // ---------- DWG ----------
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

  // ---------- Gerber RS-274X / X2 (Copper, Mask, Silkscreen, Outline, Solder Paste) ----------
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
    // Tokenize into extended commands (%...%) and regular commands (...*)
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
    let interp = 'G01'; // G01 | G02 | G03
    let multiQuad = true; // G75 default in modern Gerber; G74 sets single-quadrant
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

    // Pre-scan %TF.FileFunction so layer naming & color are ready immediately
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
        if (code === 0) continue; // comment
        const vals = fields.slice(1).map((f) => evalMacroExpr(f, vars));
        if (code === 1 && vals.length >= 4) {
          // Circle: exposure, dia, cx, cy[, rot]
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
          // Outline: exposure, nVerts, x0, y0, ..., xn, yn, rot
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
          // Vector line: exposure, width, sx, sy, ex, ey, rot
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
          // Center rectangle: exposure, w, h, cx, cy[, rot]
          if (vals[0] === 0) continue;
          const rot = ((vals[5] || 0) * Math.PI) / 180;
          rings.push(rectRing2D(vals[3], vals[4], vals[1], vals[2], rot));
          approxDia = Math.max(approxDia, Math.min(vals[1], vals[2]));
        } else if (code === 22 && vals.length >= 5) {
          // Lower-left rectangle: exposure, w, h, lx, ly[, rot]
          if (vals[0] === 0) continue;
          const rot = ((vals[5] || 0) * Math.PI) / 180;
          rings.push(rectRing2D(vals[3] + vals[1] / 2, vals[4] + vals[2] / 2, vals[1], vals[2], rot));
          approxDia = Math.max(approxDia, Math.min(vals[1], vals[2]));
        } else if (code === 5 && vals.length >= 5) {
          // Regular polygon: exposure, nVerts, cx, cy, dia[, rot]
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
      if (cmd.startsWith('G04')) continue; // comment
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

      // Extract leading G-codes (e.g. G01X... or G54D10)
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

      // Pure aperture select (D10+)
      const selOnly = /^D(\d+)$/.exec(rest);
      if (selOnly && Number(selOnly[1]) >= 10) {
        curAperture = apertures.get(Number(selOnly[1])) || curAperture;
        continue;
      }

      // Parse X, Y, I, J, D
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

  // ---------- Excellon NC Drill (.drl / .xln) ----------
  const DRILL_PALETTE = ['#38bdf8', '#e040fb', '#ffd740', '#4ade80', '#ff6b6b', '#fb923c', '#a78bfa', '#2dd4bf'];

  function parseExcellon(text, name = 'drill.drl') {
    const lines = String(text || '').split(/\r?\n/);
    let unit = 'mm';
    let zeroMode = 'TZ'; // TZ = trailing zeros omitted (leading present), LZ = leading zeros omitted
    let intDig = 3, decDig = 3;
    let absMode = true;
    let inHeader = false;
    let curTool = 0;
    let curX = 0, curY = 0;
    let fileIsNpth = /npth/i.test(name);
    let pendingAperHint = '';

    const tools = new Map(); // toolNum -> { dia, hint }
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

      // Tool definition: T01C0.300 (with optional F/S parameters)
      const tDef = /^T0*(\d+)[^C]*C([0-9.]+)/i.exec(line);
      if (tDef) {
        tools.set(Number(tDef[1]), { dia: Number(tDef[2]) || 0.5, hint: pendingAperHint });
        pendingAperHint = '';
        continue;
      }
      // Tool select: T01 / T1
      const tSel = /^T0*(\d+)$/i.exec(line);
      if (tSel && !inHeader) {
        curTool = Number(tSel[1]);
        continue;
      }
      if (inHeader) continue;

      // Routed slot: X1Y1G85X2Y2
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

      // Standard drill hit: X...Y...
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

  // ---------- Pick-and-Place / Centroid (.pos) ----------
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
        // KiCad ASCII .pos: Ref Val Package PosX PosY Rot Side (whitespace-separated, last 4 tokens are X Y Rot Side)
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
      // Orientation arrow along local +X (rotation angle) from center to edge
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

  function parseCad(input, name = '', formatOverride = '') {
    const ext = (formatOverride || extOf(name)).replace(/^\./, '').toLowerCase();
    const asText = () => (input instanceof Uint8Array ? new TextDecoder().decode(input) : String(input || ''));
    if (ext === 'stl') return parseSTL(input, name);
    if (ext === 'obj') return parseOBJ(asText(), name);
    if (ext === 'step' || ext === 'stp') return parseSTEP(asText(), name);
    if (ext === 'igs' || ext === 'iges') return parseIGES(asText(), name);
    if (ext === '3mf') return parse3MF(input, name);
    if (ext === 'ply') return parsePLY(input, name);
    if (ext === 'glb' || ext === 'gltf') return parseGLTF(input, name);
    if (ext === 'off') return parseOFF(asText(), name);
    if (ext === 'amf') return parseAMF(asText(), name);
    if (ext === 'dxf') return parseDXF(asText(), name);
    if (ext === 'dwg') return parseDWG(input, name);
    if (GERBER_EXTS.has(ext)) return parseGerber(asText(), name);
    if (EXCELLON_EXTS.has(ext)) return parseExcellon(asText(), name);
    if (CPL_EXTS.has(ext)) return parsePickAndPlace(asText(), name);
    throw new Error(`Unsupported CAD format: .${ext || 'unknown'}`);
  }

  // Same grouping as the viewer's explodeGroups (shell ids when present, else part ids).
  function meshExplodeGroups(scene) {
    const triCount = scene.triParts.length;
    const byShell = !!(scene.triGroups && scene.triGroups.length === triCount);
    const ids = byShell ? scene.triGroups : scene.triParts;
    let count = byShell ? 0 : scene.parts.length;
    for (let i = 0; i < triCount; i++) if (ids[i] + 1 > count) count = ids[i] + 1;
    return { ids, count: Math.max(1, count), byShell };
  }

  // Smoothed vertex normals, AO, per-vertex part/group ids and feature edges for the GPU.
  // Pure on scene data, so the import worker runs it off the main thread and the scene cache stores it.
  function buildMeshData(scene) {
    const triCount = scene.triParts.length;
    const pos = scene.positions;
    const fNorm = scene.normals;
    const tParts = scene.triParts;
    const R = Math.max(1e-4, scene.bounds.radius);
    const quant = 2000 / R;
    const keyOf = (x, y, z) => `${Math.round(x * quant)},${Math.round(y * quant)},${Math.round(z * quant)}`;

    const vertMap = new Map();
    const triAreas = new Float32Array(triCount);
    const triKeys = new Array(triCount * 3);
    const edgeMap = new Map();

    for (let i = 0; i < triCount; i++) {
      const p9 = i * 9;
      const ax = pos[p9], ay = pos[p9 + 1], az = pos[p9 + 2];
      const bx = pos[p9 + 3], by = pos[p9 + 4], bz = pos[p9 + 5];
      const cx = pos[p9 + 6], cy = pos[p9 + 7], cz = pos[p9 + 8];
      const ux = bx - ax, uy = by - ay, uz = bz - az;
      const vx = cx - ax, vy = cy - ay, vz = cz - az;
      triAreas[i] = Math.max(1e-9, Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) * 0.5);
      const part = tParts[i];
      const ka = keyOf(ax, ay, az), kb = keyOf(bx, by, bz), kc = keyOf(cx, cy, cz);
      triKeys[i * 3] = ka; triKeys[i * 3 + 1] = kb; triKeys[i * 3 + 2] = kc;
      for (const k of [ka, kb, kc]) {
        const vk = `${part}:${k}`;
        let list = vertMap.get(vk);
        if (!list) { list = []; vertMap.set(vk, list); }
        list.push(i);
      }
      const pairs = [[ka, kb, ax, ay, az, bx, by, bz], [kb, kc, bx, by, bz, cx, cy, cz], [kc, ka, cx, cy, cz, ax, ay, az]];
      for (const [k1, k2, x1, y1, z1, x2, y2, z2] of pairs) {
        if (k1 === k2) continue;
        const ek = k1 < k2 ? `${part}:${k1}|${k2}` : `${part}:${k2}|${k1}`;
        let rec = edgeMap.get(ek);
        if (!rec) {
          rec = { part, x1, y1, z1, x2, y2, z2, n0: i, count: 1, crease: false };
          edgeMap.set(ek, rec);
        } else {
          rec.count += 1;
          if (!rec.crease) {
            const o0 = rec.n0 * 3, o1 = i * 3;
            const d = fNorm[o0] * fNorm[o1] + fNorm[o0 + 1] * fNorm[o1 + 1] + fNorm[o0 + 2] * fNorm[o1 + 2];
            if (d < 0.895) rec.crease = true;
          }
        }
      }
    }

    const vNormals = new Float32Array(triCount * 9);
    const vAo = new Float32Array(triCount * 3);
    const vPart = new Float32Array(triCount * 3);
    const groups = meshExplodeGroups(scene);
    const groupIds = groups.ids;
    const vGroup = new Float32Array(triCount * 3);
    const SMOOTH_COS = 0.82;

    for (let i = 0; i < triCount; i++) {
      const n3 = i * 3;
      const fnx = fNorm[n3], fny = fNorm[n3 + 1], fnz = fNorm[n3 + 2];
      const part = tParts[i];
      for (let c = 0; c < 3; c++) {
        const k = triKeys[i * 3 + c];
        const list = vertMap.get(`${part}:${k}`);
        let sx = 0, sy = 0, sz = 0, dotSum = 0, dotCnt = 0;
        if (list) {
          for (let m = 0; m < list.length; m++) {
            const j = list[m];
            const jn = j * 3;
            const nx = fNorm[jn], ny = fNorm[jn + 1], nz = fNorm[jn + 2];
            const d = fnx * nx + fny * ny + fnz * nz;
            dotSum += d; dotCnt += 1;
            if (d >= SMOOTH_COS) {
              const w = triAreas[j];
              sx += nx * w; sy += ny * w; sz += nz * w;
            }
          }
        }
        const len = Math.hypot(sx, sy, sz);
        const outN = (i * 3 + c) * 3;
        if (len > 1e-9) { vNormals[outN] = sx / len; vNormals[outN + 1] = sy / len; vNormals[outN + 2] = sz / len; }
        else { vNormals[outN] = fnx; vNormals[outN + 1] = fny; vNormals[outN + 2] = fnz; }

        const avgDot = dotCnt > 0 ? dotSum / dotCnt : 1;
        vAo[i * 3 + c] = 0.84 + 0.16 * Math.max(0, Math.min(1, avgDot));
        vPart[i * 3 + c] = part;
        vGroup[i * 3 + c] = groupIds[i];
      }
    }

    const edgeVerts = [];
    const edgeParts = [];
    const edgeGroups = [];
    const isBrep = (scene.format === 'STEP' || scene.format === 'IGES') && (scene.cadFeatures?.faces?.length > 0);
    if (!isBrep || !(scene.edges && scene.edges.length)) {
      for (const rec of edgeMap.values()) {
        if ((!isBrep && rec.count === 1) || rec.crease) {
          edgeVerts.push(rec.x1, rec.y1, rec.z1, rec.x2, rec.y2, rec.z2);
          edgeParts.push(rec.part, rec.part);
          edgeGroups.push(groupIds[rec.n0], groupIds[rec.n0]);
        }
      }
    }
    for (const edge of scene.edges || []) {
      const pts = edge.points;
      for (let k = 0; k + 1 < pts.length; k++) {
        const ax = pts[k][0], ay = pts[k][1], az = pts[k][2] || 0;
        const bx = pts[k + 1][0], by = pts[k + 1][1], bz = pts[k + 1][2] || 0;
        if (!isBrep && triCount > 0) {
          const k1 = keyOf(ax, ay, az), k2 = keyOf(bx, by, bz);
          if (k1 === k2) continue;
          const ek = k1 < k2 ? `${edge.part}:${k1}|${k2}` : `${edge.part}:${k2}|${k1}`;
          if (edgeMap.has(ek)) continue;
        }
        edgeVerts.push(ax, ay, az, bx, by, bz);
        edgeParts.push(edge.part, edge.part);
        const eg = groups.byShell ? -1 : edge.part;
        edgeGroups.push(eg, eg);
      }
    }

    return {
      triCount,
      vNormals,
      vAo,
      vPart,
      triAreas,
      edgePositions: new Float32Array(edgeVerts),
      edgeParts: new Float32Array(edgeParts),
      vGroup,
      edgeGroups: new Float32Array(edgeGroups),
      groupCount: groups.count,
      edgeVertCount: edgeParts.length,
    };
  }

  // Binary scene cache codec ('CCS1'): JSON metadata plus 8-byte aligned typed-array payloads.
  // Layout: magic(4) · u32 jsonBytes · json (space-padded so data starts 8-aligned) · data.
  // Lossless for everything a structured clone of a scene carries that JSON would not:
  // typed arrays, Map, Set, NaN/±Infinity and undefined array slots.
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

  // The numeric key must be collision-free on the reference quantization grid; otherwise use the stock map.
  function buildMeshDataPackedStep(scene: ClankerCadScene) {
    const triCount = scene.triParts.length, pos = scene.positions, fNorm = scene.normals, tParts = scene.triParts;
    if (scene.format !== 'STEP' || scene.triFaces?.length !== triCount || !triCount)
      return buildMeshData(scene);
    const quant = 2000 / Math.max(1e-4, scene.bounds.radius);
    const low = scene.bounds.min.map(x => Math.round(x * quant)), high = scene.bounds.max.map(x => Math.round(x * quant));
    const dx = 1 + high[0] - low[0], dy = 1 + high[1] - low[1], dz = 1 + high[2] - low[2];
    const capacity = triCount * 3 + 1;
    if (low.some(x => !Number.isSafeInteger(x)) || high.some(x => !Number.isSafeInteger(x))
      || dx <= 0 || dy <= 0 || dz <= 0 || !Number.isSafeInteger(dx * dy * dz) || !Number.isSafeInteger(capacity * capacity)
      || capacity > 0xffffffff)
      return buildMeshData(scene);
    const keyOf = (x: number, y: number, z: number) => {
      const a = Math.round(x * quant) - low[0], b = Math.round(y * quant) - low[1], c = Math.round(z * quant) - low[2];
      if (!(a >= 0 && a < dx && b >= 0 && b < dy && c >= 0 && c < dz))
        return -1;
      return (a * dy + b) * dz + c;
    };
    const byPart = new Map<number, Map<number, number>>();
    const first = new Int32Array(capacity), last = new Int32Array(capacity), next = new Int32Array(capacity);
    let vertCount = 0, occ = 0;
    function vertex(part: number, key: number, i: number) {
      let map = byPart.get(part);
      if (!map) {
        map = new Map();
        byPart.set(part, map);
      }
      let id = map.get(key);
      const n = ++occ;
      if (id === undefined) {
        id = vertCount++;
        map.set(key, id);
        first[id] = n;
      }
      else
        next[last[id]] = n;
      last[id] = n;
      return id;
    }
    const triAreas = new Float32Array(triCount), triIds = new Uint32Array(3 * triCount);
    type Edge = {
      part: number;
      x1: number;
      y1: number;
      z1: number;
      x2: number;
      y2: number;
      z2: number;
      n0: number;
      count: number;
      crease: boolean;
    };
    const edgeMap = new Map<number, Edge>();
    const hasEdges = Boolean(scene.edges?.length), isBrep = Boolean(scene.cadFeatures?.faces?.length);
    const edgeKey = (id1: number, id2: number) => id1 < id2 ? id1 * capacity + id2 : id2 * capacity + id1;
    function edge(part: number, id1: number, id2: number, x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, i: number) {
      if (id1 === id2)
        return;
      const k = edgeKey(id1, id2);
      const rec = edgeMap.get(k);
      if (!rec) {
        edgeMap.set(k, { part, x1, y1, z1, x2, y2, z2, n0: i, count: 1, crease: false });
        return;
      }
      rec.count++;
      if (rec.crease)
        return;
      const a = rec.n0 * 3, b = i * 3;
      rec.crease = fNorm[a] * fNorm[b] + fNorm[a + 1] * fNorm[b + 1] + fNorm[a + 2] * fNorm[b + 2] < .895;
    }
    for (let i = 0; i < triCount; i++) {
      const n = i * 9, j = i * 3, p = tParts[i];
      const ax = pos[n], ay = pos[n + 1], az = pos[n + 2], bx = pos[n + 3], by = pos[n + 4], bz = pos[n + 5], cx = pos[n + 6], cy = pos[n + 7], cz = pos[n + 8];
      const a = keyOf(ax, ay, az), b = keyOf(bx, by, bz), c = keyOf(cx, cy, cz);
      if (a < 0 || b < 0 || c < 0)
        return buildMeshData(scene);
      const u1 = bx - ax, u2 = by - ay, u3 = bz - az, v1 = cx - ax, v2 = cy - ay, v3 = cz - az;
      triAreas[i] = Math.max(1e-9, Math.hypot(u2 * v3 - u3 * v2, u3 * v1 - u1 * v3, u1 * v2 - u2 * v1) * .5);
      const ia = vertex(p, a, i), ib = vertex(p, b, i), ic = vertex(p, c, i);
      triIds[j] = ia;
      triIds[j + 1] = ib;
      triIds[j + 2] = ic;
      if (!isBrep || !hasEdges) {
        edge(p, ia, ib, ax, ay, az, bx, by, bz, i);
        edge(p, ib, ic, bx, by, bz, cx, cy, cz, i);
        edge(p, ic, ia, cx, cy, cz, ax, ay, az, i);
      }
    }
    const vNormals = new Float32Array(triCount * 9), vAo = new Float32Array(triCount * 3), vPart = new Float32Array(triCount * 3);
    const groups = meshExplodeGroups(scene), groupIds = groups.ids, vGroup = new Float32Array(triCount * 3);
    for (let i = 0; i < triCount; i++) {
      const n3 = i * 3, fnx = fNorm[n3], fny = fNorm[n3 + 1], fnz = fNorm[n3 + 2], part = tParts[i];
      for (let c = 0; c < 3; c++) {
        const j = n3 + c, head = first[triIds[j]];
        let sx = 0, sy = 0, sz = 0, dotSum = 0, dotCnt = 0;
        for (let m = head; m !== 0; m = next[m]) {
          const k = ((m - 1) / 3) | 0, kn = k * 3, nx = fNorm[kn], ny = fNorm[kn + 1], nz = fNorm[kn + 2];
          const d = fnx * nx + fny * ny + fnz * nz;
          dotSum += d;
          dotCnt += 1;
          if (d >= .82) {
            const w = triAreas[k];
            sx += nx * w;
            sy += ny * w;
            sz += nz * w;
          }
        }
        const len = Math.hypot(sx, sy, sz), out = j * 3;
        if (len > 1e-9) {
          vNormals[out] = sx / len;
          vNormals[out + 1] = sy / len;
          vNormals[out + 2] = sz / len;
        }
        else {
          vNormals[out] = fnx;
          vNormals[out + 1] = fny;
          vNormals[out + 2] = fnz;
        }
        const avg = dotCnt > 0 ? dotSum / dotCnt : 1;
        vAo[j] = .84 + .16 * Math.max(0, Math.min(1, avg));
        vPart[j] = part;
        vGroup[j] = groupIds[i];
      }
    }
    const edgeVerts: number[] = [], edgeParts: number[] = [], edgeGroups: number[] = [];
    for (const rec of edgeMap.values()) {
      if (!rec.crease && (isBrep || rec.count !== 1))
        continue;
      edgeVerts.push(rec.x1, rec.y1, rec.z1, rec.x2, rec.y2, rec.z2);
      edgeParts.push(rec.part, rec.part);
      edgeGroups.push(groupIds[rec.n0], groupIds[rec.n0]);
    }
    for (const e of scene.edges || []) {
      const pts = e.points;
      for (let k = 0; k + 1 < pts.length; k++) {
        const ax = pts[k][0], ay = pts[k][1], az = pts[k][2] || 0;
        const bx = pts[k + 1][0], by = pts[k + 1][1], bz = pts[k + 1][2] || 0;
        if (!isBrep) {
          const ka = keyOf(ax, ay, az), kb = keyOf(bx, by, bz);
          if (ka < 0 || kb < 0)
            return buildMeshData(scene);
          if (ka === kb)
            continue;
          const map = byPart.get(e.part), a = map?.get(ka), b = map?.get(kb);
          if (a !== undefined && b !== undefined && edgeMap.has(edgeKey(a, b)))
            continue;
        }
        edgeVerts.push(ax, ay, az, bx, by, bz);
        edgeParts.push(e.part, e.part);
        const g = groups.byShell ? -1 : e.part;
        edgeGroups.push(g, g);
      }
    }
    return { triCount, vNormals, vAo, vPart, triAreas, edgePositions: new Float32Array(edgeVerts),
      edgeParts: new Float32Array(edgeParts), vGroup, edgeGroups: new Float32Array(edgeGroups),
      groupCount: groups.count, edgeVertCount: edgeParts.length };
  }

  const api = {
    CAD_3D_EXTS, CAD_2D_EXTS, CAD_EXTS, GERBER_EXTS, EXCELLON_EXTS, CPL_EXTS,
    SOURCE_PROGRAM_RULES, listCadProgramDefaults, detectSourceProgram, extractStepProgramHints, extractIgesProgramHints,
    detectAutoOrientation, resolveSceneOrientation,
    isCadExt, formatLabel, inflateRaw,
    parseSTL, parseOBJ, parseOBJStream, parseSTEP, parseIGES, parse3MF, parsePLY, parseGLTF, parseOFF, parseAMF, parseDXF, parseDWG, parseGerber, parseExcellon, parsePickAndPlace, parseCad, finalizeScene, partColor, encodeScene, decodeScene, buildMeshData, buildMeshDataPackedStep,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else globalThis.cadParsers = api;
})();
