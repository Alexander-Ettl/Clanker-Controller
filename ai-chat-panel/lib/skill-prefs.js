'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ICONS_DIR = path.resolve(__dirname, '..', 'media', 'context-icons');
const GROQ_CHAT_URL = 'https://api.groq.com/openai/v1/chat/completions';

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
];

let cachedPresets = null;

function presetIcons(dir = ICONS_DIR) {
  if (dir === ICONS_DIR && cachedPresets) return cachedPresets;
  const out = {};
  for (const [id] of PRESET_LIST) {
    try {
      const raw = fs.readFileSync(path.join(dir, `${id}.svg`), 'utf8').trim();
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

function normalizeSkillPrefs(raw) {
  const favorites = Array.isArray(raw?.favorites)
    ? [...new Set(raw.favorites.map((s) => String(s || '').trim()).filter(Boolean))]
    : [];
  const icons = {};
  if (raw?.icons && typeof raw.icons === 'object') {
    for (const [name, entry] of Object.entries(raw.icons)) {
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
  return { favorites, icons };
}

function resolveSkillIconSvg(entry, presets = presetIcons()) {
  if (!entry) return '';
  if (entry.kind === 'preset') return presets[entry.id] || '';
  if (entry.kind === 'svg') return sanitizeSkillSvg(entry.svg);
  return '';
}

const FALLBACK_MOTIFS = [
  [/front[- ]?end|web|ui|glass|css|layout|design|figma|slide|deck/i, '<rect x="2.2" y="2.6" width="11.6" height="10.8" rx="2.2"/><path d="M2.2 5.8h11.6M6.2 5.8v7.6"/><circle cx="10.1" cy="9.6" r="1.4"/>'],
  [/write|writing|slop|cv|resume|latex|paper|doc|readme/i, '<path d="M3.5 12.5h9M4.5 9.5 10.6 3.4a1.3 1.3 0 0 1 1.8 1.8L6.3 11.3l-2.3.5z"/>'],
  [/anki|flash|study|card|learn|memory/i, '<rect x="2.5" y="4.5" width="9.5" height="7.5" rx="1.6"/><path d="M5 4.5V3.4A1.4 1.4 0 0 1 6.4 2h6A1.4 1.4 0 0 1 13.8 3.4v5.7a1.4 1.4 0 0 1-1.4 1.4H12"/>'],
  [/test|check|ship|audit|verify|debug|fix|bug/i, '<path d="M8 2.2 13 4.3v3.8c0 3-2 5.1-5 6-3-.9-5-3-5-6V4.3z"/><path d="m5.8 8.2 1.6 1.6 3-3.2"/>'],
  [/sync|cloud|deploy|worker|git|config|devops/i, '<path d="M4.6 11.8h7a2.4 2.4 0 0 0 .3-4.8A3.8 3.8 0 0 0 4.7 6a2.8 2.8 0 0 0-.1 5.8z"/><path d="M8 8.2v3.6M6.5 9.7 8 8.2l1.5 1.5"/>'],
  [/agent|swarm|workflow|team|load|route/i, '<circle cx="8" cy="3.6" r="1.6"/><circle cx="3.6" cy="12" r="1.6"/><circle cx="12.4" cy="12" r="1.6"/><path d="M7.2 5 4.4 10.6M8.8 5l2.8 5.6M5.2 12h5.6"/>'],
  [/audio|voice|sound|music|wav|mic/i, '<path d="M3 8v0M5.5 5.2v5.6M8 3v10M10.5 5.2v5.6M13 8v0"/>'],
  [/plant|sim|cad|3d|hardware|pcb|product/i, '<path d="m8 2.2 5 2.8v6L8 13.8 3 11V5z"/><path d="M3 5l5 2.9L13 5M8 7.9v5.9"/>'],
  [/image|photo|flow|video|media|gflow/i, '<rect x="2.4" y="3" width="11.2" height="10" rx="2"/><circle cx="6" cy="6.6" r="1.1"/><path d="m3 11.4 3.4-3.1 2.2 2 1.7-1.6 2.7 2.7"/>'],
];

function synthesizeFallbackSvg(skill) {
  const hay = `${skill?.name || ''} ${skill?.description || ''}`;
  for (const [re, inner] of FALLBACK_MOTIFS) {
    if (re.test(hay)) return sanitizeSkillSvg(`<svg viewBox="0 0 16 16">${inner}</svg>`);
  }
  const seed = [...String(skill?.name || 'skill')].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) & 0xffff, 7);
  const shapes = [
    '<polygon points="8,2 13.5,8 8,14 2.5,8"/><circle cx="8" cy="8" r="1.8"/>',
    '<path d="M8 2.2 9.7 6.3 13.8 8 9.7 9.7 8 13.8 6.3 9.7 2.2 8 6.3 6.3z"/>',
    '<rect x="3" y="3" width="10" height="10" rx="2.5"/><path d="M6 8h4M8 6v4"/>',
    '<circle cx="8" cy="8" r="5.5"/><path d="m5.8 8.2 1.6 1.6 3-3.2"/>',
  ];
  return sanitizeSkillSvg(`<svg viewBox="0 0 16 16">${shapes[seed % shapes.length]}</svg>`);
}

async function generateSkillIcon({ skill, groqKey = '', fetchImpl = globalThis.fetch } = {}) {
  const name = String(skill?.name || 'skill').trim();
  const desc = String(skill?.description || '').trim().slice(0, 260);
  if (groqKey && typeof fetchImpl === 'function') {
    try {
      const response = await fetchImpl(GROQ_CHAT_URL, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${groqKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'llama-3.3-70b-versatile',
          temperature: 0.35,
          max_tokens: 320,
          messages: [
            {
              role: 'system',
              content: 'Output ONLY a single clean minimalist 16x16 Lucide-style <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">...</svg> icon using 2-5 simple geometric elements (path, circle, rect, line, polygon). No text, no fills, no explanation, no markdown fences.',
            },
            {
              role: 'user',
              content: `Create a recognizable 16x16 monochrome icon for the AI skill "${name}". Description: ${desc || name}`,
            },
          ],
        }),
        signal: AbortSignal.timeout(12000),
      });
      if (response.ok) {
        const data = await response.json();
        const content = data?.choices?.[0]?.message?.content || '';
        const clean = sanitizeSkillSvg(content);
        if (clean) return { svg: clean, source: 'ai' };
      }
    } catch {}
  }
  return { svg: synthesizeFallbackSvg({ name, description: desc }), source: 'synth' };
}

// Icons for skills whose job a preset already draws; any other skill shows its abbreviation until the user picks one.
const DEFAULT_SKILL_ICONS = {
  'web-frontend-design': 'frontend',
  'liquid-glass-ui': 'design',
  'clanker-ui': 'design',
  'core-web-engine-2026': 'performance',
  'ship-check': 'testing',
  'review-agent': 'testing',
  'improve-software': 'debugging',
  'anti-ai-slop-writing': 'language',
  'anki-deck-builder': 'study',
  'latex-paper-en': 'documentation',
  'openai-docs': 'documentation',
  'xyz-cv': 'notes',
  'slide-deck': 'ideas',
  'council': 'planning',
  'tesler': 'planning',
  'claude-config-sync': 'devops',
  'find-skills': 'research',
  'product-foundation-2026': 'research',
  'plant-simulation': 'math',
  'plantsim-simtalk': 'math',
  'ponytail': 'performance',
  'permissioned-github': 'security',
  'automation': 'schedule',
  'run-workflow': 'schedule',
  'swarm': 'organizing',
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
  skillIcon,
  PRESET_LIST,
  presetIcons,
  sanitizeSkillSvg,
  normalizeSkillPrefs,
  resolveSkillIconSvg,
  synthesizeFallbackSvg,
  generateSkillIcon,
};
