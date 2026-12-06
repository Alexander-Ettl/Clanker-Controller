'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { classify, parse, toXdgTrigger } = require('../media/voice-hotkey.js');
const { scanConflicts, parseKdeShortcuts, normalizeClankerHotkey } = require('../lib/hotkey-conflicts.js');
const { createHotkeyDispatcher } = require('../lib/hotkey-dispatch.js');
const { DictateSocket } = require('../lib/dictate-socket.js');
const { ensureDesktopEntry } = require('../lib/linux-portal-shortcuts.js');

test('voice-hotkey classify gives clear reasons and converts to XDG GlobalShortcuts triggers', () => {
  assert.equal(classify({ code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: false, metaKey: false }).reason, 'bare-key');
  assert.equal(classify({ code: 'KeyA', ctrlKey: false, altKey: false, shiftKey: true, metaKey: false }).reason, 'shift-letter');
  assert.equal(classify({ code: 'ControlLeft', ctrlKey: true }).reason, 'modifier-only');
  assert.equal(classify({ code: 'Tab', ctrlKey: true }).reason, 'unsupported-key');
  const ok = classify({ code: 'Space', ctrlKey: true, altKey: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.combo, 'Ctrl+Alt+Space');
  assert.equal(toXdgTrigger('Ctrl+Alt+Space'), 'CTRL+ALT+space');
  assert.equal(toXdgTrigger('Win+F9'), 'LOGO+F9');
  assert.equal(parse('F9').xdg, 'F9');
});

test('hotkey-conflicts parses KDE kglobalshortcutsrc, user keybindings.json removals, extensions and VS Code defaults', () => {
  const kdeIni = [
    '[com.anthropic.Claude]',
    '_k_friendly_name=Claude',
    'toggle=Ctrl+Alt+Space,Ctrl+Alt+Space,Claude shortcut: Ctrl+Alt+Space',
    '[kwin]',
    '_k_friendly_name=KWin',
    'zoom=Meta++\\tMeta+=,none,Zoom In',
    'other=none,F9,Unassigned',
    '[dev.clanker.Controller]',
    '_k_friendly_name=Clanker Controller',
    'dictate=Ctrl+Alt+Space,none,Dictate',
  ].join('\n');

  const kde = parseKdeShortcuts(kdeIni);
  assert.ok(kde.some((e) => e.stroke === 'ctrl+alt+space' && e.owner === 'Claude'));
  assert.ok(kde.some((e) => e.stroke === 'meta++' && e.owner === 'KWin'));
  assert.ok(!kde.some((e) => e.owner === 'Clanker Controller'), 'skips own app-ID group');
  assert.ok(!kde.some((e) => e.stroke === 'f9'), 'ignores inactive default column when active is none');

  assert.equal(normalizeClankerHotkey('Ctrl+Alt+Space'), 'ctrl+alt+space');

  // Ctrl+Alt+Space catches Claude Desktop in KDE.
  const claudeHit = scanConflicts({
    hotkey: 'Ctrl+Alt+Space',
    platform: 'linux',
    layers: { portalActive: true },
    sources: { kdeIniText: kdeIni, userJsonText: '[]', extensions: [] },
  });
  assert.equal(claudeHit.conflicts[0].source, 'KDE');
  assert.equal(claudeHit.conflicts[0].category, 'desktop-global');
  assert.match(claudeHit.conflicts[0].label, /Claude/);

  // F9: editor-only (!editorTextFocus) suppresses editorTextFocus-only Toggle Breakpoint; Windows global keeps it as info.
  const f9EditorOnly = scanConflicts({
    hotkey: 'F9',
    platform: 'linux',
    layers: { editorOnly: true },
    sources: { kdeIniText: kdeIni, userJsonText: '[]', extensions: [] },
  });
  assert.equal(f9EditorOnly.conflicts.length, 0);

  const f9Win = scanConflicts({
    hotkey: 'F9',
    platform: 'win32',
    layers: { windowsGlobal: true },
    sources: { userJsonText: '[]', extensions: [] },
  });
  assert.ok(f9Win.conflicts.some((c) => c.label === 'Toggle Breakpoint' && c.category === 'editor-scoped'));
  assert.ok(f9Win.uncheckedSources.some((s) => /Other Windows apps/.test(s)));

  // User keybindings.json removal `-editor.debug.action.toggleBreakpoint` removes the default warning.
  const f9Removed = scanConflicts({
    hotkey: 'F9',
    platform: 'win32',
    layers: { windowsGlobal: true },
    sources: {
      userJsonText: '// user removed F9\n[{ "key": "f9", "command": "-editor.debug.action.toggleBreakpoint" }]',
      extensions: [{ id: 'acme.ext', name: 'Acme', keybindings: { key: 'ctrl+k', command: 'acme.run' } }],
    },
  });
  assert.ok(!f9Removed.conflicts.some((c) => c.label === 'Toggle Breakpoint'));

  // Ctrl+K detects chord-prefix + extension.
  const ctrlK = scanConflicts({
    hotkey: 'Ctrl+K',
    platform: 'linux',
    layers: { editorOnly: true },
    sources: {
      kdeIniText: '',
      extensions: [{ id: 'acme.ext', name: 'Acme', keybindings: [{ key: 'ctrl+k ctrl+s', command: 'acme.save' }] }],
    },
  });
  assert.ok(ctrlK.conflicts.some((c) => c.category === 'chord-prefix'));
});

test('hotkey-dispatch deduplicates across sources within 250ms and probe swallows hits without recording', () => {
  let t = 1000;
  let recording = false;
  let begins = 0;
  let finishes = 0;
  const disp = createHotkeyDispatcher({
    mode: () => 'toggle',
    isRecording: () => recording,
    begin: () => { begins++; recording = true; },
    finish: () => { finishes++; recording = false; },
    cancel: () => { recording = false; },
    now: () => t,
  });

  // Same press arriving via windows + editor within 50ms only triggers once.
  assert.equal(disp.dispatch('windows', 'down').handled, 'action');
  assert.equal(begins, 1);
  t += 50;
  assert.equal(disp.dispatch('editor', 'down').handled, 'deduped');
  assert.equal(begins, 1);

  // Refuses to arm probe while recording.
  assert.equal(disp.armProbe().ok, false);
  t += 400;
  disp.dispatch('editor', 'down');
  assert.equal(finishes, 1);
  assert.equal(recording, false);

  // Arm probe: hits report source/phase and never start recording; trailing up after expiry is swallowed.
  const hits = [];
  const armed = disp.armProbe({ ttlMs: 15000, onHit: (h) => hits.push(h) });
  assert.equal(armed.ok, true);
  assert.equal(disp.dispatch('portal', 'down').handled, 'probe');
  assert.equal(begins, 1, 'probe never starts microphone');
  assert.equal(hits.length, 1);
  assert.equal(hits[0].source, 'portal');
  t += 20000; // probe expired before release
  assert.equal(disp.dispatch('portal', 'up').handled, 'swallowed-up');
  assert.equal(finishes, 1);
  disp.dispose();
});

test('DictateSocket relays portal down/up edges and ensureDesktopEntry writes valid desktop file', async (t) => {
  if (process.platform !== 'linux') return t.skip('Linux socket test');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-portal-sock-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const events = [];
  const sockFile = path.join(tmp, 'test.sock');
  const sock = new DictateSocket({
    file: sockFile,
    commands: {
      toggle: () => events.push('toggle'),
      portalDown: () => events.push('portalDown'),
      portalUp: () => events.push('portalUp'),
    },
  });
  assert.equal(sock.start(), true);
  t.after(() => sock.stop());

  const net = require('node:net');
  const sendLine = (line) => new Promise((resolve, reject) => {
    const c = net.createConnection(sockFile, () => c.write(`${line}\n`));
    let out = '';
    c.on('data', (d) => { out += d.toString(); });
    c.on('end', () => resolve(out.trim()));
    c.on('error', reject);
  });

  assert.equal(await sendLine('down portal'), 'ok');
  assert.equal(await sendLine('up portal'), 'ok');
  assert.equal(await sendLine('toggle'), 'ok');
  assert.deepEqual(events, ['portalDown', 'portalUp', 'toggle']);

  const desktop = ensureDesktopEntry({ scriptPath: '/home/u/.clanker/clanker-dictate', env: { XDG_DATA_HOME: tmp }, platform: 'linux' });
  const text = fs.readFileSync(desktop, 'utf8');
  assert.match(text, /Name=Clanker Controller/);
  assert.match(text, /NoDisplay=true/);
  assert.match(text, /Exec=\/home\/u\/\.clanker\/clanker-dictate/);
});
