'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { extensionRoot } = require('./paths.ts');

const ICONS_FILE = path.join(extensionRoot(), 'media', 'context-icons.json');
const ICONS_DIR = path.join(extensionRoot(), 'media', 'context-icons');

const PRESET_LIST = [
  ['frontend', 'Frontend'],
  ['design', 'Design'],
  ['backend', 'Backend'],
  ['database', 'Database'],
  ['debugging', 'Debugging'],
  ['testing', 'Testing'],
  ['devops', 'DevOps'],
  ['security', 'Security'],
  ['performance', 'Performance'],
  ['planning', 'Planning'],
  ['research', 'Research'],
  ['documentation', 'Docs'],
  ['motion', 'Motion'],
  ['voice', 'Voice'],
  ['schedule', 'Schedule'],
  ['notes', 'Notes'],
  ['organizing', 'Organize'],
  ['ideas', 'Ideas'],
  ['math', 'Math'],
  ['language', 'Language'],
  ['study', 'Study'],
  ['auth', 'Auth'],
  ['life', 'Life'],
  ['general', 'General'],
  ['council', 'Council'],
  ['agents', 'Agents'],
  ['writing', 'Writing'],
  ['slides', 'Slides'],
  ['cad', '3D / CAD'],
  ['sheetmetal', 'Sheet Metal'],
  ['mechanism', 'Mechanisms'],
  ['factory', 'Simulation'],
  ['image', 'Image'],
  ['video', 'Video'],
  ['code', 'Code'],
  ['terminal', 'Terminal'],
  ['git', 'Git'],
  ['cloud', 'Cloud'],
  ['rocket', 'Ship'],
  ['checklist', 'Checklist'],
  ['compass', 'Strategy'],
  ['globe', 'Web'],
  ['sparkles', 'AI / Magic'],
  ['wrench', 'Tools'],
  ['puzzle', 'Plugins'],
  ['briefcase', 'Career'],
  ['chart', 'Analytics'],
  ['cards', 'Flashcards'],
  // Professions and fields beyond software
  ['bolt', 'Electrical'],
  ['chip', 'Electronics'],
  ['waveform', 'Signals'],
  ['antenna', 'Wireless'],
  ['battery', 'Batteries'],
  ['solar', 'Energy'],
  ['robot', 'Robotics'],
  ['bot', 'Robot Head'],
  ['neural', 'Machine Learning'],
  ['print3d', '3D Printing'],
  ['gear', 'Manufacturing'],
  ['hammer', 'Construction'],
  ['flame', 'Welding / Heat'],
  ['droplet', 'Fluids'],
  ['building', 'Architecture'],
  ['map', 'Maps / GIS'],
  ['car', 'Automotive'],
  ['plane', 'Aerospace'],
  ['anchor', 'Maritime'],
  ['truck', 'Logistics'],
  ['atom', 'Physics'],
  ['molecule', 'Chemistry'],
  ['dna', 'Biology'],
  ['microscope', 'Lab / QA'],
  ['medical', 'Medicine'],
  ['heart', 'Healthcare'],
  ['sprout', 'Agriculture'],
  ['leaf', 'Environment'],
  ['planet', 'Space'],
  ['scale', 'Legal'],
  ['landmark', 'Government'],
  ['coins', 'Finance'],
  ['receipt', 'Accounting'],
  ['table', 'Spreadsheets'],
  ['megaphone', 'Marketing'],
  ['cart', 'Commerce'],
  ['users', 'People / HR'],
  ['headset', 'Support'],
  ['chat', 'Messaging'],
  ['mail', 'Email'],
  ['newspaper', 'Journalism'],
  ['music', 'Music'],
  ['camera', 'Photo'],
  ['palette', 'Art'],
  ['shirt', 'Fashion'],
  ['chef', 'Food'],
  ['dumbbell', 'Fitness'],
  ['gamepad', 'Gaming'],
  ['ticket', 'Events / Travel'],
];

let cachedPresets = null;

function presetIcons(dir = ICONS_DIR) {
  if (dir === ICONS_DIR && cachedPresets) return cachedPresets;
  const out = {};
  let bundled = null;
  if (dir === ICONS_DIR) {
    try { bundled = JSON.parse(fs.readFileSync(ICONS_FILE, 'utf8')); } catch {}
  } else if (typeof dir === 'string' && dir.endsWith('.json')) {
    try { bundled = JSON.parse(fs.readFileSync(dir, 'utf8')); } catch {}
  }
  for (const [id] of PRESET_LIST) {
    try {
      const raw = bundled && typeof bundled[id] === 'string'
        ? bundled[id].trim()
        : fs.readFileSync(path.join(dir, `${id}.svg`), 'utf8').trim();
      const safe = sanitizeSkillSvg(raw);
      if (safe) out[id] = safe;
    } catch {}
  }
  if (dir === ICONS_DIR) cachedPresets = out;
  return out;
}

const SAFE_SVG_TAGS = new Set(['path', 'circle', 'rect', 'line', 'polyline', 'polygon', 'ellipse', 'g']);
const SAFE_SVG_ATTRS = new Set(['d', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'width', 'height', 'points', 'transform', 'fill', 'stroke', 'stroke-width', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-rule', 'clip-rule']);
const SAFE_SVG_VAL = /^[a-zA-Z0-9\s.,%#()+-]+$/;

function sanitizeSkillSvg(raw) {
  const match = /<svg\b([^>]*)>([\s\S]*?)<\/svg>/i.exec(String(raw || ''));
  if (!match || match[0].length > 3000) return '';
  const rawVb = /viewBox\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1]?.trim() || '0 0 16 16';
  const vb = /^-?\d+(?:\.\d+)?(?:\s+-?\d+(?:\.\d+)?){3}$/.test(rawVb) ? rawVb : '0 0 16 16';
  const body = match[2].replace(/<!--[\s\S]*?-->/g, '');
  const parts = [];
  let hasShape = false;
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)\b([^>]*?)(\/?)>/g;
  for (let m = tagRe.exec(body); m; m = tagRe.exec(body)) {
    const [, closing, rawTag, rawAttrs, selfClosing] = m;
    const tag = rawTag.toLowerCase();
    if (!SAFE_SVG_TAGS.has(tag)) continue;
    if (closing) {
      if (tag === 'g') parts.push('</g>');
      continue;
    }
    const attrs = [];
    const attrRe = /(?:^|[\s/])([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    for (let a = attrRe.exec(rawAttrs); a; a = attrRe.exec(rawAttrs)) {
      const name = a[1].toLowerCase();
      const val = (a[2] ?? a[3] ?? '').trim();
      if (!SAFE_SVG_ATTRS.has(name) || !val || !SAFE_SVG_VAL.test(val) || /url\s*\(|expression\s*\(|javascript:/i.test(val)) continue;
      attrs.push(`${name}="${val}"`);
    }
    if (tag !== 'g') hasShape = true;
    const attrStr = attrs.length ? ` ${attrs.join(' ')}` : '';
    parts.push(tag === 'g' && !selfClosing ? `<g${attrStr}>` : `<${tag}${attrStr}/>`);
  }
  if (!hasShape) return '';
  return `<svg viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${parts.join('')}</svg>`;
}

// Skills that spawn multi-agent workflows, alter global environment config, or manage meta-tooling.
// Excluded from Auto Skill Matcher by default unless the user explicitly opts them in under Settings > Skills.
const DEFAULT_AUTO_EXCLUDED_SKILLS = new Set([
  'council',
  'claude-config-sync',
  'clanker-load-agent',
  'find-skills',
  'swarm',
  'swarm_monitor',
  'swarm_pane',
  'run-workflow',
  'conversations',
  'agy-customizations',
  'antigravity-guide',
  'automation',
  'permissioned-github',
]);

function isSkillAutoExcludedByDefault(skill) {
  if (!skill || typeof skill !== 'object') return false;
  if (skill.disableModelInvocation === true) return true;
  const name = String(skill.name || '').trim().toLowerCase();
  if (!name) return true;
  return DEFAULT_AUTO_EXCLUDED_SKILLS.has(name);
}

function isSkillAutoEnabled(skill, autoMatch = {}) {
  const name = typeof skill === 'string' ? skill.trim() : String(skill?.name || '').trim();
  if (!name) return false;
  if (autoMatch && typeof autoMatch === 'object' && Object.hasOwn(autoMatch, name) && typeof autoMatch[name] === 'boolean') {
    return autoMatch[name];
  }
  return !isSkillAutoExcludedByDefault(typeof skill === 'string' ? { name } : skill);
}

function normalizeSkillPrefs(raw) {
  const favorites = Array.isArray(raw?.favorites)
    ? [...new Set(raw.favorites.map((s) => String(s || '').trim()).filter(Boolean))]
    : [];
  const icons = {};
  if (raw?.icons && typeof raw.icons === 'object') {
    for (const [name, entry] of Object.entries(raw.icons) as [string, any][]) {
      const key = String(name || '').trim();
      if (!key || !entry || typeof entry !== 'object') continue;
      if (entry.kind === 'preset' && typeof entry.id === 'string' && PRESET_LIST.some(([id]) => id === entry.id)) {
        icons[key] = { kind: 'preset', id: entry.id };
      } else if (entry.kind === 'svg' && typeof entry.svg === 'string') {
        const clean = sanitizeSkillSvg(entry.svg);
        if (clean) icons[key] = { kind: 'svg', svg: clean };
      }
    }
  }
  const autoMatch = {};
  if (raw?.autoMatch && typeof raw.autoMatch === 'object' && !Array.isArray(raw.autoMatch)) {
    for (const [name, value] of Object.entries(raw.autoMatch)) {
      const key = String(name || '').trim();
      if (key && typeof value === 'boolean') autoMatch[key] = value;
    }
  }
  return { favorites, icons, autoMatch };
}

function resolveSkillIconSvg(entry, presets = presetIcons()) {
  if (!entry) return '';
  if (entry.kind === 'preset') return presets[entry.id] || '';
  if (entry.kind === 'svg') return sanitizeSkillSvg(entry.svg);
  return '';
}

// Domain-matched SVG variation pools (each category provides multiple distinct, semantically accurate icons
// so repeated AI Generate clicks always yield creative, on-theme variations even offline).
const FALLBACK_MOTIFS: Array<[RegExp, string[]]> = [
  [/council|debate|committee|panel|review|critique|vote|judge|opinion|consensus/i, [
    // Three people / agents in council
    '<circle cx="8" cy="5.2" r="1.7"/><path d="M5 13.2v-.8a3 3 0 0 1 6 0v.8"/><circle cx="3.5" cy="6.6" r="1.3"/><path d="M1.5 13.2v-.6a2.1 2.1 0 0 1 2.1-2.1"/><circle cx="12.5" cy="6.6" r="1.3"/><path d="M14.5 13.2v-.6a2.1 2.1 0 0 0-2.1-2.1"/>',
    // Two agents debating across a central dialogue
    '<circle cx="4" cy="5.4" r="1.6"/><path d="M1.6 13.2v-.9a2.4 2.4 0 0 1 4.8 0v.9"/><circle cx="12" cy="5.4" r="1.6"/><path d="M9.6 13.2v-.9a2.4 2.4 0 0 1 4.8 0v.9"/><path d="M6.6 7.4h2.8M7.6 5.6l1.8 1.8-1.8 1.8"/>',
    // Three agents around a circular roundtable
    '<circle cx="8" cy="8.2" r="2.2"/><circle cx="8" cy="2.9" r="1.3"/><circle cx="3.4" cy="11.2" r="1.3"/><circle cx="12.6" cy="11.2" r="1.3"/><path d="M8 4.2v1.8M4.5 10.4 6.1 9.3M11.5 10.4 9.9 9.3"/>',
    // Twin opposing speech bubbles
    '<path d="M2.2 3.2h7.6a1.4 1.4 0 0 1 1.4 1.4v3.8a1.4 1.4 0 0 1-1.4 1.4H5.2L3 11.8v-2H2.2"/><path d="M11.2 6.4h2.6a1.2 1.2 0 0 1 1.2 1.2v3.6a1.2 1.2 0 0 1-1.2 1.2H13v1.8l-2-1.8H7.4"/>',
    // Balanced scales of independent judgment
    '<path d="M8 2.6v10.8M4.5 13.4h7M3 5.4h10"/><path d="M3 5.4 1.8 9.2a2.2 2.2 0 0 0 4.4 0L5 5.4M13 5.4l-1.2 3.8a2.2 2.2 0 0 0 4.4 0L15 5.4"/>',
  ]],
  [/agent|swarm|workflow|team|load|route|orchestrat|multi|parallel/i, [
    '<circle cx="8" cy="3.6" r="1.6"/><circle cx="3.6" cy="12" r="1.6"/><circle cx="12.4" cy="12" r="1.6"/><path d="M7.2 5 4.4 10.6M8.8 5l2.8 5.6M5.2 12h5.6"/>',
    '<circle cx="8" cy="8" r="2"/><circle cx="3.2" cy="4.2" r="1.3"/><circle cx="12.8" cy="4.2" r="1.3"/><circle cx="3.2" cy="11.8" r="1.3"/><circle cx="12.8" cy="11.8" r="1.3"/><path d="M4.3 5 6.4 6.7M11.7 5 9.6 6.7M4.3 11 6.4 9.3M11.7 11 9.6 9.3"/>',
    '<rect x="2.2" y="3" width="3.6" height="3.6" rx="1"/><rect x="10.2" y="3" width="3.6" height="3.6" rx="1"/><rect x="6.2" y="9.8" width="3.6" height="3.6" rx="1"/><path d="M5.8 4.8h4.4M4 6.6v1.6h4v1.6M12 6.6v1.6H8"/>',
    '<circle cx="3.6" cy="8" r="1.6"/><circle cx="12.4" cy="4.2" r="1.6"/><circle cx="12.4" cy="11.8" r="1.6"/><path d="M5.2 7.3 10.8 4.8M5.2 8.7l5.6 2.5"/>',
  ]],
  [/slide|deck|pitch|present/i, [
    '<rect x="2.2" y="2.8" width="11.6" height="8" rx="1.5"/><path d="M8 10.8v2.8M5.2 13.6h5.6M5 8.2 7 6.2l1.8 1.4 2.4-2.4"/>',
    '<rect x="2.2" y="3.2" width="11.6" height="8.2" rx="1.6"/><path d="M4.8 6.4h6.4M4.8 8.8h4M8 11.4v2.2"/>',
    '<rect x="2" y="4.2" width="10" height="7.6" rx="1.4"/><path d="M5 4.2V3a1.2 1.2 0 0 1 1.2-1.2h6.6A1.2 1.2 0 0 1 14 3v6.2a1.2 1.2 0 0 1-1.2 1.2H12"/><path d="M4.6 8.2h4.8"/>',
    '<rect x="2.4" y="2.8" width="11.2" height="7.8" rx="1.4"/><path d="M5.2 13.4 8 10.6l2.8 2.8"/><circle cx="6.2" cy="6.6" r="1.4"/><path d="M9.2 5.8h2.4M9.2 7.8h1.8"/>',
  ]],
  [/front[- ]?end|web|ui|glass|css|layout|design|figma|palette/i, [
    '<rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2.2"/><path d="M2.2 5.8h11.6M6.2 5.8v7.6"/><circle cx="10.1" cy="9.6" r="1.4"/>',
    '<path d="M8 13.8 3.6 8.6 5.8 2.5h4.4l2.2 6.1z"/><circle cx="8" cy="7.4" r="1.2"/><path d="M8 8.6v5.2"/>',
    '<rect x="2.4" y="2.6" width="7.2" height="7.2" rx="1.8"/><rect x="6.4" y="6.2" width="7.2" height="7.2" rx="1.8"/>',
    '<circle cx="8" cy="8" r="5.6"/><circle cx="6" cy="6.2" r="0.9"/><circle cx="10" cy="6.2" r="0.9"/><circle cx="5.8" cy="9.4" r="0.9"/><path d="M10.4 10.4a1.6 1.6 0 1 1-1.6 1.6"/>',
  ]],
  [/write|writing|slop|cv|resume|latex|paper|doc|readme|copy|letter/i, [
    '<path d="M3.2 12.8h9.6M4.2 9.8 10.6 3.4a1.3 1.3 0 0 1 1.8 1.8L6 11.6l-2.3.5z"/>',
    '<path d="M4.2 2.4h5.4l3 3v8.2a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 13.6V3.6a1.2 1.2 0 0 1 1.2-1.2z"/><path d="M9.6 2.4v3h3M5.4 8.2h5.2M5.4 10.8h3.6"/>',
    '<path d="M13.2 2.8C9.4 3.2 6.2 6 4.4 10.4L3 13.4l3-1.4c4.4-1.8 7.2-5 7.6-8.8z"/><path d="M3 13.4 9 7.4"/>',
    '<rect x="2.6" y="3" width="10.8" height="10" rx="1.8"/><path d="M5 6h6M5 8.5h6M5 11h3.5"/>',
  ]],
  [/anki|flash|study|card|learn|memory|exam/i, [
    '<rect x="2.5" y="4.5" width="9.5" height="7.5" rx="1.6"/><path d="M5 4.5V3.4A1.4 1.4 0 0 1 6.4 2h6A1.4 1.4 0 0 1 13.8 3.4v5.7a1.4 1.4 0 0 1-1.4 1.4H12"/>',
    '<path d="M2 6.2 8 3.2l6 3-6 3z"/><path d="M4.5 7.5v3.6c0 1 1.6 1.8 3.5 1.8s3.5-.8 3.5-1.8V7.5M14 6.2v4.4"/>',
    '<path d="M3 3.4A1.6 1.6 0 0 1 4.6 2H8v11.6H4.6A1.6 1.6 0 0 1 3 12z"/><path d="M13 3.4A1.6 1.6 0 0 0 11.4 2H8v11.6h3.4A1.6 1.6 0 0 0 13 12z"/>',
    '<rect x="2.6" y="3.2" width="10.8" height="9.6" rx="2"/><path d="m5.6 8.2 1.7 1.7 3.2-3.4"/>',
  ]],
  [/test|check|ship|audit|verify|debug|fix|bug|qa|release/i, [
    '<path d="M8 2.2 13 4.3v3.8c0 3-2 5.1-5 6-3-.9-5-3-5-6V4.3z"/><path d="m5.8 8.2 1.6 1.6 3-3.2"/>',
    '<path d="M9.8 3.2c1.4-.3 2.7-.2 3.2.3.5.5.6 1.8.3 3.2-.6 2.1-2.2 3.8-4.4 4.4l-2-2c.6-2.2 2.3-3.8 4.4-4.4z"/><path d="M6.4 7.8 3.8 8.2 2.6 9.8l2.2.6M8.2 9.6l-.4 2.6-1.6 1.2-.6-2.2"/>',
    '<rect x="2.6" y="2.6" width="10.8" height="10.8" rx="2"/><path d="m5.2 6.4 1.1 1.1 2-2.1M9.2 6.6h2M5.2 10.2l1.1 1.1 2-2.1M9.2 10.4h2"/>',
    '<circle cx="8" cy="8.5" r="3.4"/><path d="M6.2 5.2a2 2 0 0 1 3.6 0M8 5.2v6.6M4.6 8.5H2.4M11.4 8.5h2.2M5.2 6.2 3.6 4.8M10.8 6.2l1.6-1.4"/>',
  ]],
  [/sync|cloud|deploy|worker|git|config|devops|docker|cli/i, [
    // Cloud wired to distributed nodes
    '<path d="M4.6 9.6h7a2.2 2.2 0 0 0 .3-4.3A3.4 3.4 0 0 0 5.2 4.6a2.5 2.5 0 0 0-.6 5z"/><path d="M8 9.6v2.6M4.8 12.2h6.4"/><circle cx="4.8" cy="13.5" r="0.9"/><circle cx="8" cy="13.5" r="0.9"/><circle cx="11.2" cy="13.5" r="0.9"/>',
    // CI/CD infinity loop
    '<path d="M5.4 5.8a2.2 2.2 0 1 0 0 4.4c1.6 0 3.6-4.4 5.2-4.4a2.2 2.2 0 1 1 0 4.4c-1.6 0-3.6-4.4-5.2-4.4z"/><path d="M10.4 4.3 11.9 5.8 10.4 7.3"/>',
    // Horizontal commit rail with diamond merge commit & tag
    '<path d="M3.6 10.8h2.2M10.2 10.8h2.2"/><circle cx="2.6" cy="10.8" r="1.1"/><circle cx="13.4" cy="10.8" r="1.1"/><polygon points="8,8.5 10.3,10.8 8,13.1 5.7,10.8"/><path d="M8 8.5V6.4"/><rect x="5.5" y="3" width="5" height="3.4" rx="1"/>',
    // Split-pane console window
    '<rect x="2.2" y="2.8" width="11.6" height="10.4" rx="1.8"/><path d="M2.2 5.8h11.6M8 5.8v7.4M4.2 8.2l1.4 1.2-1.4 1.2M9.8 8.4h2.4M9.8 10.8h1.8"/>',
  ]],
  [/audio|voice|sound|music|wav|mic|speech|dictat/i, [
    // Speaking profile with sound waves
    '<circle cx="5.8" cy="5.5" r="2.1"/><path d="M2.5 13v-.8a3.2 3.2 0 0 1 6.4 0v.8M10.4 6a2.3 2.3 0 0 1 0 3.2M12.2 4.4a4.5 4.5 0 0 1 0 6.4"/>',
    // Acoustic waveform inside rounded badge
    '<rect x="2.4" y="3.2" width="11.2" height="9.6" rx="2"/><path d="M4.2 8h1.4l1-2.6 1.6 5.2 1.4-3.4.8.8h1.4"/>',
    '<path d="M3 6.2h2.6l3-2.6v8.8l-3-2.6H3z"/><path d="M11 6a2.8 2.8 0 0 1 0 4M12.8 4.4a5 5 0 0 1 0 7.2"/>',
    '<circle cx="8" cy="8" r="5.5"/><path d="M5.5 8.8v-1.6M8 10.6V5.4M10.5 8.8v-1.6"/>',
  ]],
  [/plant|sim|cad|3d|hardware|pcb|product|solidcraft|sheetmetal|mech/i, [
    // Dimensioned L-bracket CAD drafting part
    '<path d="M3 2.8h3.4v6.4h6.4v3.4H3z"/><path d="M3 14.2h9.8M9.6 2.8h3.2v3.2"/>',
    '<circle cx="6.2" cy="9.4" r="2.3"/><path d="M6.2 6.1v1M6.2 11.7v1M2.9 9.4h1M8.5 9.4h1"/><circle cx="11.2" cy="5.2" r="1.7"/><path d="M11.2 2.7v.8M11.2 6.9v.8M8.7 5.2h.8M12.9 5.2h.8"/>',
    '<path d="M3.4 3.2h3v6.6h6.4v3H3.4z"/><path d="M6.4 9.8 9 7.2"/>',
    '<path d="M2.4 13.2V7l4 2.3V7l4 2.3V3.5h3.2v9.7z"/><path d="M5 11h1.4M8.5 11h1.4"/>',
  ]],
  [/image|photo|flow|video|media|gflow|gallery|camera/i, [
    // Stacked Polaroid prints
    '<path d="M5 3.6V2.8A1 1 0 0 1 6 1.8h6.8a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-1"/><rect x="2.4" y="4" width="9" height="10" rx="1.2"/><rect x="4" y="5.6" width="5.8" height="5.4" rx="0.4"/>',
    // Aperture iris lens
    '<circle cx="8" cy="8" r="5.6"/><path d="M9.5 5.4 12.4 10.4M6.5 5.4h5.8M5 8l3-5M6.5 10.6 3.6 5.6M9.5 10.6H3.7M11 8l-3 5"/>',
    // Film clapperboard
    '<rect x="2.4" y="6.8" width="11.2" height="6.6" rx="1.2"/><path d="M2.4 6.8 13 4.2l-.6-2.1L2 4.7zM5.6 3.8l1.2 2M9 3l1.2 2"/>',
    '<rect x="2.4" y="3.2" width="11.2" height="9.6" rx="2"/><path d="M5 11 10.6 5.4M9.2 4.2l2.6 2.6"/>',
  ]],
  [/search|find|research|market|discover|explore|skill/i, [
    // Binoculars
    '<circle cx="4.6" cy="10.4" r="2.4"/><circle cx="11.4" cy="10.4" r="2.4"/><path d="M2.8 8.8 4.4 4.6a1 1 0 0 1 1-.7h.8M13.2 8.8 11.6 4.6a1 1 0 0 0-1-.7h-.8M7 10h2M6.2 5.8h3.6"/>',
    '<circle cx="8" cy="8" r="5.6"/><polygon points="10.4,5.6 8.9,8.9 5.6,10.4 7.1,7.1"/>',
    '<circle cx="8" cy="8" r="5.4"/><circle cx="8" cy="8" r="2.4"/><path d="M8 2.6v1.6M8 11.8v1.6M2.6 8h1.6M11.8 8h1.6"/>',
    // Pie chart with highlight wedge
    '<path d="M12.5 9A5 5 0 1 1 7 3.5V9z"/><path d="M9 2.4A5 5 0 0 1 13.6 7H9z"/>',
  ]],
];

const GENERIC_FALLBACK_SHAPES = [
  '<polygon points="8,2.2 12.6,6.8 8,13.8 3.4,6.8"/><path d="M3.4 6.8h9.2"/>',
  '<polygon points="8,2 13.5,8 8,14 2.5,8"/><circle cx="8" cy="8" r="1.8"/>',
  '<circle cx="8" cy="8" r="5.5"/><polygon points="10.3,5.7 8.9,8.9 5.7,10.3 7.1,7.1"/>',
  '<polygon points="8,2.2 13,5.1 13,10.9 8,13.8 3,10.9 3,5.1"/><circle cx="8" cy="8" r="1.8"/>',
  '<circle cx="5.8" cy="8" r="3.4"/><circle cx="10.2" cy="8" r="3.4"/>',
  '<path d="M8 2.4 13.4 12.6H2.6z"/><circle cx="8" cy="9.4" r="1.2"/>',
  '<circle cx="8" cy="8" r="5.5"/><path d="M5.2 8a2.8 2.8 0 0 1 5.6 0M8 5.2v5.6"/>',
  '<rect x="3" y="3" width="10" height="10" rx="2.5"/><path d="M6 8h4M8 6v4"/>',
];

const AI_CREATIVE_ANGLES = [
  'a bold, instantly readable literal object silhouette',
  'a fresh two-element visual metaphor showing the concept in action',
  'a clean human/agent-centered emblem with clear silhouettes',
  'a precision technical symbol using crisp geometric balance',
  'a minimalist overlapping-layers mark with clear depth',
  'an editorial line-art emblem with one strong focal motif',
  'a dynamic directional or relational diagram in minimal strokes',
  'an iconic badge-free open glyph with generous negative space',
];

function pickDifferent(candidates, avoidSet, random = Math.random) {
  const sanitized = candidates.map((inner) => sanitizeSkillSvg(`<svg viewBox="0 0 16 16">${inner}</svg>`)).filter(Boolean);
  if (!sanitized.length) return '';
  const fresh = sanitized.filter((svg) => !avoidSet.has(svg));
  const pool = fresh.length ? fresh : sanitized;
  const idx = Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * pool.length);
  return pool[idx];
}

function synthesizeFallbackSvg(skill, { previousSvg = '', avoidSvgs = [], random = Math.random } = {}) {
  const hay = `${skill?.name || ''} ${skill?.description || ''}`;
  const avoidSet = new Set([previousSvg, ...(Array.isArray(avoidSvgs) ? avoidSvgs : [])].map((s) => sanitizeSkillSvg(s)).filter(Boolean));
  const matched = [];
  for (const [re, variants] of FALLBACK_MOTIFS) {
    if (re.test(hay)) matched.push(...variants);
  }
  if (matched.length) {
    const picked = pickDifferent(matched, avoidSet, random);
    if (picked) return picked;
  }
  return pickDifferent(GENERIC_FALLBACK_SHAPES, avoidSet, random);
}

async function generateSkillIcon({
  skill,
  complete,
  previousSvg = '',
  avoidSvgs = [],
  random = Math.random,
}: Record<string, any> = {}) {
  const name = String(skill?.name || 'skill').trim();
  const desc = String(skill?.description || '').trim().slice(0, 260);
  const cleanPrev = sanitizeSkillSvg(previousSvg);
  const avoidList = [...new Set([cleanPrev, ...(Array.isArray(avoidSvgs) ? avoidSvgs : []).map((s) => sanitizeSkillSvg(s))].filter(Boolean))].slice(-4);
  if (complete) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = Number(random()) || 0;
      const angle = AI_CREATIVE_ANGLES[Math.floor(Math.max(0, Math.min(0.999999, r)) * AI_CREATIVE_ANGLES.length)];
      const variantSeed = Math.floor((Number(random()) || Math.random()) * 900000) + 100000;
      const avoidNote = avoidList.length
        ? `\nIMPORTANT: The user asked for a NEW variation (seed #${variantSeed}). You MUST create a noticeably different visual metaphor and shape composition from these previous icon(s): ${avoidList.join(' | ')}`
        : `\nCreative variation seed #${variantSeed}.`;
      try {
        const content = await complete({
          timeout_ms: 12000,
          temperature: attempt === 0 ? 0.92 : 1.05,
          max_tokens: 340,
          messages: [
            {
              role: 'system',
              content: 'Output ONLY a single clean minimalist 16x16 Lucide-style <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">...</svg> icon using 2-7 simple geometric elements (path, circle, rect, line, polygon). Convey the real-world meaning of the skill vividly (e.g. for a council or debate show multiple people/agents or speech exchange, never a generic box with a plus sign). No text, no fills, no explanation, no markdown fences.',
            },
            {
              role: 'user',
              content: `Create a recognizable 16x16 monochrome icon for the AI skill "${name}".\nDescription: ${desc || name}\nVisual angle for this variation: ${angle}.${avoidNote}`,
            },
          ],
        });
        const clean = sanitizeSkillSvg(content);
        if (clean && (!cleanPrev || clean !== cleanPrev)) return { svg: clean, source: 'ai' };
      } catch {}
    }
  }
  return { svg: synthesizeFallbackSvg({ name, description: desc }, { previousSvg: cleanPrev, avoidSvgs: avoidList, random }), source: 'synth' };
}

// Icons for skills whose job a preset already draws; any other skill shows its abbreviation until the user picks one.
const DEFAULT_SKILL_ICONS = {
  '2d-visual-design': 'frontend',
  'web-frontend-design': 'frontend',
  'liquid-glass-ui': 'design',
  'clanker-ui': 'design',
  'core-web-engine-2026': 'globe',
  'ship-check': 'rocket',
  'review-agent': 'checklist',
  'improve-software': 'wrench',
  'anti-ai-slop-writing': 'writing',
  'anki-deck-builder': 'cards',
  'latex-paper-en': 'documentation',
  'openai-docs': 'documentation',
  'xyz-cv': 'briefcase',
  'slide-deck': 'slides',
  'council': 'council',
  'tesler': 'sparkles',
  'claude-config-sync': 'cloud',
  'clanker-load-agent': 'agents',
  'find-skills': 'research',
  'product-foundation-2026': 'compass',
  'gflow': 'image',
  'plant-simulation': 'factory',
  'plantsim-simtalk': 'factory',
  'ponytail': 'performance',
  'permissioned-github': 'security',
  'automation': 'schedule',
  'run-workflow': 'planning',
  'swarm': 'agents',
  'cad-design': 'cad',
  'blender': 'cad',
  'electrical-engineering': 'bolt',
  'dataviz': 'chart',
  'clanker-ui-blocks': 'chart',
  'text-to-cad:pcb': 'chip',
  'text-to-cad:print3d': 'print3d',
  'text-to-cad:robot-simulation': 'robot',
  'text-to-cad:render': 'camera',
  'text-to-cad:sendcutsend': 'sheetmetal',
  'onshape-featurescript': 'code',
  'solidcraft-modeling': 'cad',
  'solidcraft-editing': 'wrench',
  'solidcraft-checking': 'checklist',
  'solidcraft-mechanisms': 'mechanism',
  'solidcraft-sheetmetal': 'sheetmetal',
  'solidcraft-plugins': 'puzzle',
  'solidcraft-reporting': 'debugging',
  'agy-customizations': 'puzzle',
  'conversations': 'general',
};

/** The user's icon for a skill, else the built-in one; `source` says which (empty: none, the bar draws the abbreviation). */
function skillIcon(name, entry, presets = presetIcons()) {
  const custom = resolveSkillIconSvg(entry, presets);
  if (custom) return { svg: custom, source: 'custom' };
  const preset = presets[DEFAULT_SKILL_ICONS[name]];
  return preset ? { svg: preset, source: 'default' } : { svg: '', source: '' };
}

module.exports = {
  DEFAULT_SKILL_ICONS,
  DEFAULT_AUTO_EXCLUDED_SKILLS,
  isSkillAutoExcludedByDefault,
  isSkillAutoEnabled,
  skillIcon,
  PRESET_LIST,
  presetIcons,
  sanitizeSkillSvg,
  normalizeSkillPrefs,
  resolveSkillIconSvg,
  synthesizeFallbackSvg,
  generateSkillIcon,
};
