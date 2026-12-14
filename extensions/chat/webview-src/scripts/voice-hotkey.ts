// The dictation hotkey as a string ("Ctrl+Alt+Space"): captured from a key event in Settings, classified with clear
// usability reasons, parsed into Windows virtual-key codes and XDG GlobalShortcuts triggers.
// Pure; window.voiceHotkey in the webview, require() in the host.
(function (root) {
  'use strict';

  // [name shown, KeyboardEvent flag, virtual-key code, xdg modifier]
  const MODIFIERS = [
    ['Ctrl', 'ctrlKey', 0x11, 'CTRL'],
    ['Alt', 'altKey', 0x12, 'ALT'],
    ['Shift', 'shiftKey', 0x10, 'SHIFT'],
    ['Win', 'metaKey', 0x5B, 'LOGO'],
  ];
  const MODIFIER_CODES = /^(Control|Alt|Shift|Meta|OS)(Left|Right)$/;
  const RESERVED_CODES = /^(Escape|Backspace|Delete)$/;

  const KEYS: Record<string, { name: string; vk: number; xdg: string }> = {}; // KeyboardEvent.code -> { name, vk, xdg }
  const add = (code, name, vk, xdg = name.toLowerCase()) => { KEYS[code] = { name, vk, xdg }; };
  for (let i = 0; i < 26; i++) {
    const ch = String.fromCharCode(65 + i);
    add(`Key${ch}`, ch, 0x41 + i, ch.toLowerCase());
  }
  for (let i = 0; i < 10; i++) add(`Digit${i}`, String(i), 0x30 + i, String(i));
  for (let i = 1; i <= 24; i++) add(`F${i}`, `F${i}`, 0x70 + i - 1, `F${i}`);
  Object.entries({
    Space: ['Space', 0x20, 'space'], Backquote: ['`', 0xC0, 'grave'], Minus: ['-', 0xBD, 'minus'], Equal: ['=', 0xBB, 'equal'],
    Comma: [',', 0xBC, 'comma'], Period: ['.', 0xBE, 'period'], Slash: ['/', 0xBF, 'slash'], Semicolon: [';', 0xBA, 'semicolon'],
    Quote: ["'", 0xDE, 'apostrophe'], BracketLeft: ['[', 0xDB, 'bracketleft'], BracketRight: [']', 0xDD, 'bracketright'], Backslash: ['\\', 0xDC, 'backslash'],
    Insert: ['Insert', 0x2D, 'Insert'], Home: ['Home', 0x24, 'Home'], End: ['End', 0x23, 'End'],
    PageUp: ['PageUp', 0x21, 'Prior'], PageDown: ['PageDown', 0x22, 'Next'], Pause: ['Pause', 0x13, 'Pause'],
  }).forEach(([code, [name, vk, xdg]]) => add(code, name, vk, xdg));
  const BY_NAME = Object.fromEntries(Object.values(KEYS).map((key) => [key.name, key]));

  // A hotkey that is only a letter, or Shift and a letter, would fire while typing: it needs a real modifier, or to be an F key.
  const usable = (mods, key) => Boolean(key) && (/^F\d+$/.test(key.name) || mods.some((name) => name !== 'Shift'));

  /**
   * Classifies a keydown event for the Settings key-capture UI.
   * Returns { ok, combo, reason, message, mods, altGr }.
   */
  function classify(event) {
    const code = String(event?.code || '');
    const mods = MODIFIERS.filter(([, flag]) => event?.[flag]).map(([name]) => name);
    if (MODIFIER_CODES.test(code)) {
      return { ok: false, combo: null, reason: 'modifier-only', message: `${mods.join(' + ') || 'Modifier'} + press another key…`, mods, altGr: false };
    }
    if (RESERVED_CODES.test(code)) {
      return { ok: false, combo: null, reason: 'reserved', message: 'Esc cancels capture; Backspace or Delete clears the hotkey.', mods, altGr: false };
    }
    const key = KEYS[code];
    if (!key) {
      return { ok: false, combo: null, reason: 'unsupported-key', message: 'This key cannot be used as a dictation hotkey. Try an F key or Ctrl/Alt + letter.', mods, altGr: false };
    }
    if (!usable(mods, key)) {
      const reason = mods.includes('Shift') ? 'shift-letter' : 'bare-key';
      const message = reason === 'shift-letter'
        ? `Shift+${key.name} would fire while typing. Add Ctrl, Alt or Win (or use an F key).`
        : `${key.name} alone would fire while typing. Add Ctrl, Alt or Win (or use an F key).`;
      return { ok: false, combo: null, reason, message, mods, altGr: false };
    }
    const combo = [...mods, key.name].join('+');
    const altGr = Boolean(
      (typeof event?.getModifierState === 'function' && event.getModifierState('AltGraph'))
      || (mods.includes('Ctrl') && mods.includes('Alt') && typeof event?.key === 'string' && event.key.length === 1 && !/^[a-z0-9 ]$/i.test(event.key))
    );
    return { ok: true, combo, reason: null, message: 'Usable', mods, altGr };
  }

  /** "Ctrl+Alt+Space" from a keydown event, or null while only modifiers are down or the combination would fire while typing. */
  function fromKeyEvent(event) {
    const result = classify(event);
    return result.ok ? result.combo : null;
  }

  /** { mods: ['Ctrl'], modVks: [0x11], key: 'Space', vk: 0x20, xdg: 'CTRL+space' } for a saved hotkey string, or null. */
  function parse(text) {
    const parts = String(text || '').split('+').filter((p, i, arr) => p !== '' || i === arr.length - 1);
    const key = BY_NAME[parts.pop()];
    const mods = parts.map((name) => MODIFIERS.find(([label]) => label === name));
    if (!key || mods.some((mod) => !mod) || new Set(parts).size !== parts.length) return null;
    const names = mods.map(([name]) => name);
    if (!usable(names, key)) return null;
    const xdg = [...mods.map(([, , , tag]) => tag), key.xdg].join('+');
    return { mods: names, modVks: mods.map(([, , vk]) => vk), key: key.name, vk: key.vk, xdg };
  }

  /** Converts a saved Clanker hotkey string into an XDG GlobalShortcuts preferred_trigger string, or ''. */
  function toXdgTrigger(text) {
    return parse(text)?.xdg || '';
  }

  const api = { fromKeyEvent, classify, parse, toXdgTrigger, KEYS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.voiceHotkey = api;
})(typeof window !== 'undefined' ? window : globalThis);
