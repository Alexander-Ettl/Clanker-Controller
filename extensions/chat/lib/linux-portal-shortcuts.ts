'use strict';

// Manages the Linux XDG GlobalShortcuts portal helper (lib/clanker-shortcuts.py) so KDE Plasma 6 and GNOME Wayland
// users get a global dictation shortcut (with Hold support where release events are emitted), falling back cleanly
// to the ~/.clanker/clanker-dictate script + Unix socket when the portal is unavailable or declined (VOICE-01).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toXdgTrigger } = require('../webview-src/scripts/voice-hotkey.ts');
const { extensionRoot } = require('./paths.ts');

const APP_ID = 'dev.clanker.Controller';

function statusFilePath(env = process.env) {
  const dir = env.XDG_RUNTIME_DIR && fs.existsSync(env.XDG_RUNTIME_DIR) ? env.XDG_RUNTIME_DIR : os.tmpdir();
  const uid = typeof process.getuid === 'function' ? process.getuid() : 'user';
  return path.join(dir, `clanker-shortcuts-${uid}.json`);
}

function desktopEntryPath(env = process.env, homedir = os.homedir()) {
  const dataHome = env.XDG_DATA_HOME || path.join(homedir, '.local', 'share');
  return path.join(dataHome, 'applications', `${APP_ID}.desktop`);
}

/** Publishes `clanker-shortcuts.py` to ~/.clanker/ so Marketplace installs have a fixed helper path. */
function publishPortalHelper({ home = process.env.CLANKER_HOME || path.join(os.homedir(), '.clanker'), platform = process.platform } = {}) {
  if (platform !== 'linux') return null;
  const source = fs.readFileSync(path.join(extensionRoot(), 'lib', 'clanker-shortcuts.py'));
  const target = path.join(home, 'clanker-shortcuts.py');
  fs.mkdirSync(home, { recursive: true });
  let current = null;
  try { current = fs.readFileSync(target); } catch { /* first start */ }
  if (!current || !current.equals(source)) fs.writeFileSync(target, source);
  fs.chmodSync(target, 0o755);
  return target;
}

/** Ensures `$XDG_DATA_HOME/applications/dev.clanker.Controller.desktop` exists for xdg-desktop-portal >= 1.20. */
function ensureDesktopEntry({ scriptPath, env = process.env, homedir = os.homedir(), platform = process.platform }: Record<string, any> = {}) {
  if (platform !== 'linux') return null;
  const target = desktopEntryPath(env, homedir);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const execCmd = scriptPath || path.join(homedir, '.clanker', 'clanker-dictate');
  const content = [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Clanker Controller',
    'Comment=Dictation global shortcut helper for Clanker Controller',
    `Exec=${execCmd}`,
    'NoDisplay=true',
    'Terminal=false',
    '',
  ].join('\n');
  let existing = '';
  try { existing = fs.readFileSync(target, 'utf8'); } catch { /* new */ }
  if (existing !== content) fs.writeFileSync(target, content, 'utf8');
  return target;
}

class LinuxPortalShortcuts {
  onChange: any;
  spawn: any;
  platform: any;
  env: any;
  homedir: any;
  scriptPath: any;
  statusFile: any;
  watcher: any;
  pollTimer: any;
  lastJson: string;
  state: any;

  constructor({ onChange = (_state?: any) => {}, spawnImpl = spawn, platform = process.platform, env = process.env, homedir = os.homedir(), scriptPath = null }: Record<string, any> = {}) {
    Object.assign(this, { onChange, spawn: spawnImpl, platform, env, homedir, scriptPath });
    this.statusFile = statusFilePath(env);
    this.watcher = null;
    this.pollTimer = null;
    this.lastJson = '';
    this.state = { state: platform === 'linux' ? 'idle' : 'unsupported', trigger: '', release: 'unknown', reason: null, portalVersion: 0 };
  }

  readStatus() {
    if (this.platform !== 'linux') return this.state;
    try {
      const raw = fs.readFileSync(this.statusFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed.state === 'string') {
        // Verify helper process is still alive if active/binding.
        if ((parsed.state === 'active' || parsed.state === 'binding' || parsed.state === 'unbound') && Number.isInteger(parsed.pid)) {
          try { process.kill(parsed.pid, 0); } catch (err) {
            if (err.code === 'ESRCH') return { state: 'idle', trigger: parsed.trigger || '', release: 'unknown', reason: 'stopped', portalVersion: parsed.portalVersion || 0 };
          }
        }
        return {
          state: parsed.state,
          trigger: parsed.trigger || '',
          release: parsed.release || 'unknown',
          reason: parsed.reason || null,
          portalVersion: parsed.portalVersion || 0,
        };
      }
    } catch { /* no status file yet */ }
    return { state: 'idle', trigger: '', release: 'unknown', reason: null, portalVersion: 0 };
  }

  refresh() {
    const next = this.readStatus();
    const json = JSON.stringify(next);
    if (json !== this.lastJson) {
      this.lastJson = json;
      this.state = next;
      this.onChange(next);
    }
    return next;
  }

  watch() {
    if (this.platform !== 'linux' || this.pollTimer) return;
    this.refresh();
    this.pollTimer = setInterval(() => this.refresh(), 2000);
    this.pollTimer.unref?.();
  }

  /** Launches (or reconfigures) the single-instance portal helper. Called on user opt-in or previously bound startup. */
  start({ preferredHotkey = '', configure = false } = {}) {
    if (this.platform !== 'linux') return false;
    this.watch();
    const helper = publishPortalHelper({ platform: this.platform });
    ensureDesktopEntry({ scriptPath: this.scriptPath, env: this.env, homedir: this.homedir, platform: this.platform });
    const python = fs.existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
    const args = ['-I', helper];
    const xdg = toXdgTrigger(preferredHotkey);
    if (xdg) args.push('--trigger', xdg);
    if (configure) args.push('--configure');
    try {
      const child = this.spawn(python, args, { detached: true, stdio: 'ignore', env: this.env });
      child.unref?.();
      setTimeout(() => this.refresh(), 500).unref?.();
      setTimeout(() => this.refresh(), 1800).unref?.();
      return true;
    } catch {
      this.state = { state: 'unavailable', trigger: '', release: 'unknown', reason: 'python-missing', portalVersion: 0 };
      this.onChange(this.state);
      return false;
    }
  }

  stop() {
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    if (this.watcher) { try { this.watcher.close(); } catch {} this.watcher = null; }
  }
}

module.exports = { LinuxPortalShortcuts, publishPortalHelper, ensureDesktopEntry, statusFilePath, desktopEntryPath, APP_ID };
