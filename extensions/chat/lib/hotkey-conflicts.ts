'use strict';

// Read-only hotkey conflict scanner for Settings > Voice (VOICE-01).
// Pure `scanConflicts` takes file text / extension manifests / platform and returns structured warnings grouped by
// scope (`desktop-global`, `editor-always`, `editor-scoped`, `chord-prefix`), plus an honest list of unchecked sources.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { parse: parseClankerHotkey, KEYS } = require('../webview-src/scripts/voice-hotkey.ts');
const { parseJsonc } = require('./editor-theme.ts');

const MOD_ORDER = ['ctrl', 'shift', 'alt', 'meta'];
const MOD_ALIAS = {
  ctrl: 'ctrl', control: 'ctrl',
  shift: 'shift',
  alt: 'alt', option: 'alt',
  meta: 'meta', win: 'meta', cmd: 'meta', super: 'meta', logo: 'meta',
};
const KEY_ALIAS = {
  space: 'space', spacebar: 'space', ' ': 'space',
  pgup: 'pageup', prior: 'pageup', page_up: 'pageup', pageup: 'pageup',
  pgdown: 'pagedown', next: 'pagedown', page_down: 'pagedown', pagedown: 'pagedown',
  ins: 'insert', insert: 'insert',
  del: 'delete', delete: 'delete',
  esc: 'escape', escape: 'escape',
  oem_3: '`', backquote: '`', grave: '`',
  minus: '-', equal: '=', plus: '+', comma: ',', period: '.', slash: '/',
  semicolon: ';', quote: "'", apostrophe: "'", bracketleft: '[', bracketright: ']', backslash: '\\',
};

// Curated VS Code default shortcuts most likely to collide with dictation keys (since VS Code does not expose its
// default keybinding table to extensions). Labeled honestly as "VS Code default".
const VSCODE_DEFAULTS = [
  { key: 'f9', command: 'editor.debug.action.toggleBreakpoint', label: 'Toggle Breakpoint', when: 'editorTextFocus' },
  { key: 'shift+f9', command: 'editor.debug.action.toggleInlineBreakpoint', label: 'Inline Breakpoint', when: 'editorTextFocus' },
  { key: 'f5', command: 'workbench.action.debug.start', label: 'Start Debugging', when: '' },
  { key: 'ctrl+f5', command: 'workbench.action.debug.run', label: 'Run Without Debugging', when: '' },
  { key: 'f10', command: 'workbench.action.debug.stepOver', label: 'Debug: Step Over', when: 'inDebugMode' },
  { key: 'f11', command: 'workbench.action.toggleFullScreen', label: 'Toggle Full Screen', when: '' },
  { key: 'f12', command: 'editor.action.revealDefinition', label: 'Go to Definition', when: 'editorTextFocus' },
  { key: 'f1', command: 'workbench.action.showCommands', label: 'Command Palette', when: '' },
  { key: 'f2', command: 'editor.action.rename', label: 'Rename Symbol', when: 'editorTextFocus' },
  { key: 'f3', command: 'editor.action.nextMatchFindAction', label: 'Find Next', when: 'editorFocus' },
  { key: 'f8', command: 'editor.action.marker.nextInFiles', label: 'Next Problem', when: 'editorFocus' },
  { key: 'ctrl+p', command: 'workbench.action.quickOpen', label: 'Quick Open', when: '' },
  { key: 'ctrl+shift+p', command: 'workbench.action.showCommands', label: 'Command Palette', when: '' },
  { key: 'ctrl+space', command: 'editor.action.triggerSuggest', label: 'Trigger Suggest', when: 'editorTextFocus' },
  { key: 'ctrl+`', command: 'workbench.action.terminal.toggleTerminal', label: 'Toggle Terminal', when: '' },
  { key: 'ctrl+shift+`', command: 'workbench.action.terminal.new', label: 'New Terminal', when: '' },
  { key: 'ctrl+k', command: 'chord.prefix', label: 'VS Code Ctrl+K chords', when: '', chordPrefix: true },
  { key: 'ctrl+b', command: 'workbench.action.toggleSidebarVisibility', label: 'Toggle Primary Side Bar', when: '' },
  { key: 'ctrl+j', command: 'workbench.action.togglePanel', label: 'Toggle Panel', when: '' },
  { key: 'alt+f1', command: 'editor.action.showAccessibilityHelp', label: 'Accessibility Help', when: '' },
];

const OS_RESERVED = {
  win32: [
    { key: 'meta+l', label: 'Lock Windows' },
    { key: 'alt+f4', label: 'Close active window' },
    { key: 'ctrl+alt+delete', label: 'Windows Security screen' },
  ],
  linux: [
    { key: 'alt+f4', label: 'Close active window' },
    { key: 'meta+l', label: 'Lock screen' },
  ],
  darwin: [
    { key: 'meta+space', label: 'Spotlight Search' },
  ],
};

function normalizeSingleStroke(raw) {
  const s = String(raw || '').trim();
  if (!s || /^none$/i.test(s)) return null;
  // Match leading modifiers followed by the final key (handles literal `+` in `Meta++` and `ctrl+=`).
  const mods = new Set();
  let rest = s;
  for (;;) {
    const m = /^(ctrl|control|shift|alt|option|meta|win|cmd|super|logo)\+(.+)$/i.exec(rest);
    if (!m) break;
    mods.add(MOD_ALIAS[m[1].toLowerCase()]);
    rest = m[2];
  }
  let key = rest.trim();
  // VS Code scan-code bracket form: [KeyA], [Backquote], [Space]
  const scan = /^\[([A-Za-z0-9]+)\]$/.exec(key);
  if (scan && KEYS[scan[1]]) key = KEYS[scan[1]].name;
  const low = key.toLowerCase();
  if (MOD_ALIAS[low] && !mods.size) return null; // modifier-only entry in KDE
  const canonicalKey = KEY_ALIAS[low] || low;
  if (!canonicalKey) return null;
  const ordered = MOD_ORDER.filter((m) => mods.has(m));
  return [...ordered, canonicalKey].join('+');
}

/** Parses a VS Code keybinding string (possibly a 2-stroke chord like "ctrl+k ctrl+s") into normalized strokes. */
function parseVscodeStrokes(raw) {
  return String(raw || '').trim().split(/\s+/).map(normalizeSingleStroke).filter(Boolean);
}

/** Normalizes a Clanker hotkey string ("Ctrl+Alt+Space" -> "ctrl+alt+space"), or null if invalid. */
function normalizeClankerHotkey(hotkey) {
  const parsed = parseClankerHotkey(hotkey);
  if (!parsed) return null;
  const mods = parsed.mods.map((m) => MOD_ALIAS[m.toLowerCase()]).filter(Boolean);
  const ordered = MOD_ORDER.filter((m) => mods.includes(m));
  const key = KEY_ALIAS[parsed.key.toLowerCase()] || parsed.key.toLowerCase();
  return [...ordered, key].join('+');
}

/** Splits a KDE KConfig shortcut value (`active,default,Friendly Name`) without breaking on literal `Meta+,` keys. */
function splitKdeColumns(value) {
  const cols = [];
  let cur = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '\\' && i + 1 < value.length) {
      const next = value[i + 1];
      if (next === 't') { cur += '\t'; i++; continue; }
      if (next === ',' || next === '\\') { cur += next; i++; continue; }
    }
    // A comma immediately after `+` (e.g. `Ctrl+,`) is the comma key, not a column delimiter.
    if (ch === ',' && cols.length < 2 && !cur.endsWith('+')) {
      cols.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  cols.push(cur);
  return cols;
}

/** Parses `~/.config/kglobalshortcutsrc` into active shortcut entries, skipping `_k_*` metadata and Clanker's own app group. */
function parseKdeShortcuts(iniText, { ownAppId = 'dev.clanker.Controller' } = {}) {
  const entries = [];
  const ownLower = String(ownAppId || '').toLowerCase();
  let group = '';
  let friendlyGroup = '';
  for (const rawLine of String(iniText || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith(';')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      group = line.slice(1, -1).trim();
      friendlyGroup = group.replace(/^services\]\[/i, '').replace(/\.desktop$/i, '');
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0 || !group) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1);
    if (key === '_k_friendly_name') { friendlyGroup = val.trim() || friendlyGroup; continue; }
    if (key.startsWith('_k_')) continue;
    if (ownLower && group.toLowerCase().includes(ownLower)) continue;
    const isServiceLaunch = key === '_launch';
    const [activeCol, , friendlyAction] = isServiceLaunch ? [val, '', 'Launch'] : splitKdeColumns(val);
    if (!activeCol || /^none$/i.test(activeCol.trim())) continue;
    for (const alt of activeCol.split('\t')) {
      const stroke = normalizeSingleStroke(alt.trim());
      if (!stroke) continue;
      const action = (friendlyAction || key).trim();
      entries.push({
        stroke,
        owner: friendlyGroup || group,
        action,
        group,
        isServiceLaunch,
      });
    }
  }
  return entries;
}

function classifyWhenScope(when) {
  const w = String(when || '').trim();
  if (!w) return { scope: 'editor-always', note: 'anywhere in editor' };
  const clauses = w.split('||').map((c) => c.trim()).filter(Boolean);
  const focusRe = /\b(editorTextFocus|editorFocus|terminalFocus|inDebugMode|debugState|notebookEditorFocused|listFocus|findInputFocussed|inQuickOpen|suggestWidgetVisible)\b/;
  if (clauses.every((c) => /\beditorTextFocus\b/.test(c))) return { scope: 'editor-scoped', editorTextOnly: true, note: 'while typing in an editor' };
  if (clauses.every((c) => focusRe.test(c))) return { scope: 'editor-scoped', editorTextOnly: false, note: `when ${w.slice(0, 48)}` };
  return { scope: 'editor-always', note: `when ${w.slice(0, 48)}` };
}

function platformKeyOf(binding, platform) {
  if (platform === 'win32' && binding.win) return binding.win;
  if (platform === 'darwin' && binding.mac) return binding.mac;
  if (platform === 'linux' && binding.linux) return binding.linux;
  return binding.key || '';
}

function friendlyCommand(cmd) {
  return String(cmd || '').replace(/^workbench\.action\./, '').replace(/^editor\.action\./, '').replace(/\./g, ' ');
}

/**
 * Pure conflict scan across VS Code defaults, installed extensions, user keybindings.json, OS reserved keys, and KDE.
 * Returns { chord, conflicts, editorKey, uncheckedSources }.
 */
function scanConflicts({ hotkey, platform = process.platform, layers = {}, sources = {} }: Record<string, any> = {}) {
  const chord = normalizeClankerHotkey(hotkey);
  const uncheckedSources = [];
  if (platform === 'win32') uncheckedSources.push('Other Windows apps could not be checked.');
  else if (platform === 'darwin') uncheckedSources.push('Other macOS apps could not be checked.');
  else if (platform === 'linux' && sources.kdeIniText == null) uncheckedSources.push('Desktop shortcuts could not be checked (no KDE kglobalshortcutsrc found).');
  if (sources.hasProfiles) uncheckedSources.push('Other VS Code profiles were not checked.');

  if (!chord) return { chord: null, conflicts: [], editorKey: null, uncheckedSources };

  // 1. Collect editor bindings in VS Code resolution order: defaults -> extensions -> user keybindings.json.
  let editorBindings = [];
  for (const def of sources.defaults || VSCODE_DEFAULTS) {
    const strokes = parseVscodeStrokes(platformKeyOf(def, platform));
    if (!strokes.length) continue;
    editorBindings.push({
      strokes,
      command: def.command,
      label: def.label || friendlyCommand(def.command),
      when: def.when || '',
      source: 'VS Code default',
      chordPrefix: Boolean(def.chordPrefix),
    });
  }
  for (const ext of sources.extensions || []) {
    const rawList = Array.isArray(ext?.keybindings) ? ext.keybindings : ext?.keybindings ? [ext.keybindings] : [];
    for (const kb of rawList) {
      if (!kb || kb.command === 'aiChatPanel.dictateToggle' || String(kb.command || '').startsWith('aiChatPanel.')) continue;
      const strokes = parseVscodeStrokes(platformKeyOf(kb, platform));
      if (!strokes.length) continue;
      editorBindings.push({
        strokes,
        command: kb.command,
        label: ext.name ? `${ext.name} · ${friendlyCommand(kb.command)}` : friendlyCommand(kb.command),
        when: kb.when || '',
        source: 'Extension',
      });
    }
  }

  let userEditorKey = null;
  if (sources.userJsonText) {
    try {
      const parsed = parseJsonc(sources.userJsonText);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (!item || typeof item.command !== 'string') continue;
          const strokes = parseVscodeStrokes(platformKeyOf(item, platform));
          if (item.command === 'aiChatPanel.dictateToggle' && strokes.length) {
            userEditorKey = strokes.join(' ');
            continue;
          }
          if (item.command === '-aiChatPanel.dictateToggle') { userEditorKey = ''; continue; }
          if (item.command.startsWith('-')) {
            const targetCmd = item.command.slice(1);
            editorBindings = editorBindings.filter((b) => {
              if (b.command !== targetCmd) return true;
              if (strokes.length && b.strokes.join(' ') !== strokes.join(' ')) return true;
              if (item.when && b.when !== item.when) return true;
              return false;
            });
            continue;
          }
          if (!strokes.length) continue;
          editorBindings.push({
            strokes,
            command: item.command,
            label: friendlyCommand(item.command),
            when: item.when || '',
            source: 'keybindings.json',
          });
        }
      }
    } catch {
      uncheckedSources.push('Could not parse user keybindings.json.');
    }
  }

  const conflicts = [];
  const seen = new Set();
  const push = (entry) => {
    const sig = `${entry.category}|${entry.source}|${entry.label}`;
    if (seen.has(sig)) return;
    seen.add(sig);
    conflicts.push(entry);
  };

  // 2. OS reserved shortcuts.
  for (const res of OS_RESERVED[platform] || []) {
    if (normalizeSingleStroke(res.key) === chord) {
      push({ category: 'desktop-global', severity: 'warn', label: res.label, scope: 'system shortcut', source: 'OS' });
    }
  }

  // 3. KDE global shortcuts (Linux).
  if (sources.kdeIniText) {
    for (const kde of parseKdeShortcuts(sources.kdeIniText)) {
      if (kde.stroke !== chord) continue;
      push({
        category: 'desktop-global',
        severity: 'warn',
        label: kde.owner === kde.action ? kde.owner : `${kde.owner} · ${kde.action}`,
        scope: 'KDE global shortcut',
        source: 'KDE',
      });
    }
  }

  // 4. Editor bindings (VS Code defaults, extensions, user keybindings).
  const globalActive = Boolean(layers.windowsGlobal || layers.portalActive);
  for (const b of editorBindings) {
    const exact = b.strokes.length === 1 && b.strokes[0] === chord;
    const prefix = (b.strokes.length > 1 && b.strokes[0] === chord) || (b.chordPrefix && b.strokes[0] === chord);
    if (!exact && !prefix) continue;
    if (prefix) {
      push({
        category: 'chord-prefix',
        severity: 'warn',
        label: b.label,
        scope: 'starts multi-key VS Code chords',
        source: b.source,
      });
      continue;
    }
    const { scope, editorTextOnly, note } = classifyWhenScope(b.when);
    // In-editor-only layer (`!editorTextFocus`) does not collide with `editorTextFocus`-only bindings like F9 breakpoint.
    if (editorTextOnly && !globalActive && layers.editorOnly) continue;
    push({
      category: scope,
      severity: scope === 'editor-always' ? 'warn' : 'info',
      label: b.label,
      scope: note,
      source: b.source,
    });
  }

  // Sort strongest warnings first: desktop-global -> editor-always -> chord-prefix -> editor-scoped.
  const rank = { 'desktop-global': 0, 'editor-always': 1, 'chord-prefix': 2, 'editor-scoped': 3 };
  conflicts.sort((a, b) => (rank[a.category] ?? 9) - (rank[b.category] ?? 9));

  return { chord, conflicts, editorKey: userEditorKey, uncheckedSources };
}

/** Reads local editor keybindings, extension contributions, and KDE shortcuts from disk (best-effort, never throws). */
function readConflictSources({ globalStorageFsPath = null, extensions = [], platform = process.platform, env = process.env, homedir = os.homedir() } = {}) {
  let userJsonText = null;
  let hasProfiles = false;
  const userDir = globalStorageFsPath ? path.resolve(globalStorageFsPath, '..', '..') : null;
  if (userDir) {
    try { userJsonText = fs.readFileSync(path.join(userDir, 'keybindings.json'), 'utf8'); } catch { /* missing is normal */ }
    try { hasProfiles = fs.existsSync(path.join(userDir, 'profiles')); } catch { /* ignore */ }
  }
  const extEntries = [];
  for (const ext of extensions || []) {
    const pkg = ext?.packageJSON;
    const kbs = pkg?.contributes?.keybindings;
    if (!kbs) continue;
    extEntries.push({ id: ext.id, name: pkg.displayName || pkg.name || ext.id, keybindings: kbs });
  }
  let kdeIniText = null;
  if (platform === 'linux') {
    const cfgHome = env.XDG_CONFIG_HOME || path.join(homedir, '.config');
    try { kdeIniText = fs.readFileSync(path.join(cfgHome, 'kglobalshortcutsrc'), 'utf8'); } catch { /* not KDE */ }
  }
  return { userJsonText, extensions: extEntries, kdeIniText, hasProfiles };
}

module.exports = { normalizeClankerHotkey, normalizeSingleStroke, parseVscodeStrokes, parseKdeShortcuts, scanConflicts, readConflictSources, VSCODE_DEFAULTS };
