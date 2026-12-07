'use strict';

// Cross-platform activity indicator for Clanker Controller:
// 1. Summarizes live running agents/tools and pending approvals/questions/routine gates
//    for the VS Code bottom status bar item (all platforms).
// 2. Mirrors running progress and approval count badges onto the OS taskbar icon:
//    - Linux (KDE Plasma / GNOME / Unity): persistent session D-Bus Unity LauncherEntry signal
//      (progress bar while running; Discord-style numeric badge + urgent hint on approval).
//    - Windows: persistent hidden PowerShell helper using Win32 ITaskbarList3
//      (TBPF_INDETERMINATE loading sweep while running; amber TBPF_PAUSED + 16x16 count overlay on approval).

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LINUX_DBUS_BRIDGE = String.raw`
import json, sys, threading, time
try:
    from gi.repository import Gio, GLib
except Exception:
    sys.exit(0)

try:
    conn = Gio.bus_get_sync(Gio.BusType.SESSION, None)
except Exception:
    sys.exit(0)

PATH = "/com/canonical/Unity/LauncherEntry/clanker"
IFACE = "com.canonical.Unity.LauncherEntry"
lock = threading.Lock()
state = {"mode": "idle", "count": 0, "appUri": "application://code.desktop", "seq": 0}
stop_evt = threading.Event()

def emit(app_uri, props):
    try:
        conn.emit_signal(None, PATH, IFACE, "Update", GLib.Variant("(sa{sv})", (app_uri, props)))
        conn.flush_sync(None)
    except Exception:
        pass

def clear(app_uri):
    emit(app_uri, {
        "progress-visible": GLib.Variant("b", False),
        "progress": GLib.Variant("d", 0.0),
        "count-visible": GLib.Variant("b", False),
        "count": GLib.Variant("x", 0),
        "urgent": GLib.Variant("b", False),
    })

def apply_current(step=0):
    with lock:
        mode = state["mode"]
        count = int(state["count"] or 0)
        app_uri = state["appUri"]
    if mode == "approval" and count > 0:
        emit(app_uri, {
            "progress-visible": GLib.Variant("b", False),
            "progress": GLib.Variant("d", 0.0),
            "count-visible": GLib.Variant("b", True),
            "count": GLib.Variant("x", count),
            "urgent": GLib.Variant("b", True),
        })
    elif mode == "running":
        # Gentle animated progress sweep so KDE Plasma shows live activity on the taskbar icon.
        waves = (0.22, 0.42, 0.64, 0.84, 0.62, 0.40)
        emit(app_uri, {
            "progress-visible": GLib.Variant("b", True),
            "progress": GLib.Variant("d", waves[step % len(waves)]),
            "count-visible": GLib.Variant("b", False),
            "count": GLib.Variant("x", 0),
            "urgent": GLib.Variant("b", False),
        })
    else:
        clear(app_uri)

def pulse_loop():
    step = 0
    while not stop_evt.wait(0.85):
        with lock:
            running = state["mode"] == "running"
        if running:
            step += 1
            apply_current(step)

t = threading.Thread(target=pulse_loop, daemon=True)
t.start()

try:
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if msg.get("cmd") == "quit":
            break
        with lock:
            state["mode"] = msg.get("state", "idle")
            state["count"] = int(msg.get("count") or 0)
            if msg.get("appUri"):
                state["appUri"] = msg["appUri"]
        apply_current(0)
finally:
    stop_evt.set()
    with lock:
        app_uri = state["appUri"]
    clear(app_uri)
`;

const WIN32_TASKBAR_BRIDGE = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

public static class ClankerTaskbar {
  [ComImport, Guid("ea1afb91-9e28-4b86-90e9-9e9f8a5eefaf"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface ITaskbarList3 {
    void HrInit();
    void AddTab(IntPtr hwnd);
    void DeleteTab(IntPtr hwnd);
    void ActivateTab(IntPtr hwnd);
    void SetActiveAlt(IntPtr hwnd);
    void MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
    void SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
    void SetProgressState(IntPtr hwnd, int tbpFlags);
    void RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
    void UnregisterTab(IntPtr hwndTab);
    void SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
    void SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint dwReserved);
    void ThumbBarAddButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
    void ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, IntPtr pButtons);
    void ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
    void SetOverlayIcon(IntPtr hwnd, IntPtr hIcon, [MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
    void SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string pszTip);
    void SetThumbnailClip(IntPtr hwnd, IntPtr prcClip);
  }
  [ComImport, Guid("56fdf344-fd6d-11d0-958a-006097c9a090"), ClassInterface(ClassInterfaceType.None)]
  private class TaskbarInstance {}

  [DllImport("user32.dll", SetLastError = true)]
  private static extern bool DestroyIcon(IntPtr hIcon);

  private static ITaskbarList3 _tb;
  private static IntPtr _lastIcon = IntPtr.Zero;

  private static ITaskbarList3 Tb() {
    if (_tb == null) {
      _tb = (ITaskbarList3)new TaskbarInstance();
      _tb.HrInit();
    }
    return _tb;
  }

  private static void ClearIcon(IntPtr hwnd) {
    Tb().SetOverlayIcon(hwnd, IntPtr.Zero, "");
    if (_lastIcon != IntPtr.Zero) { DestroyIcon(_lastIcon); _lastIcon = IntPtr.Zero; }
  }

  public static void Apply(IntPtr hwnd, string state, int count) {
    if (hwnd == IntPtr.Zero) return;
    if (state == "approval" && count > 0) {
      Tb().SetProgressState(hwnd, 8); // TBPF_PAUSED (amber highlight)
      Tb().SetProgressValue(hwnd, 100, 100);
      ClearIcon(hwnd);
      using (var bmp = new Bitmap(16, 16))
      using (var g = Graphics.FromImage(bmp)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using (var bg = new SolidBrush(Color.FromArgb(255, 245, 158, 11))) {
          g.FillEllipse(bg, 0, 0, 15, 15);
        }
        string label = count > 9 ? "9+" : count.ToString();
        using (var font = new Font("Segoe UI", label.Length > 1 ? 6.5f : 8.5f, FontStyle.Bold, GraphicsUnit.Point))
        using (var fg = new SolidBrush(Color.FromArgb(255, 20, 20, 24)))
        using (var sf = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center }) {
          g.DrawString(label, font, fg, new RectangleF(0, 0, 16, 16), sf);
        }
        _lastIcon = bmp.GetHicon();
        Tb().SetOverlayIcon(hwnd, _lastIcon, "Clanker approval required");
      }
    } else if (state == "running") {
      ClearIcon(hwnd);
      Tb().SetProgressState(hwnd, 1); // TBPF_INDETERMINATE (green loading sweep)
    } else {
      ClearIcon(hwnd);
      Tb().SetProgressState(hwnd, 0); // TBPF_NOPROGRESS
    }
  }
}
"@ -ReferencedAssemblies System.Drawing

function Find-HostHwnd([int]$startPid) {
  $cur = $startPid
  for ($i = 0; $i -lt 8 -and $cur -gt 0; $i++) {
    try {
      $p = Get-Process -Id $cur -ErrorAction Stop
      if ($p.MainWindowHandle -ne [IntPtr]::Zero) { return $p.MainWindowHandle }
      $parent = (Get-CimInstance Win32_Process -Filter "ProcessId=$cur" -ErrorAction SilentlyContinue).ParentProcessId
      if (-not $parent -or $parent -eq $cur) { break }
      $cur = [int]$parent
    } catch { break }
  }
  $fallback = Get-Process -Name "Code","Code - Insiders","Antigravity","VSCodium" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero } | Select-Object -First 1
  if ($fallback) { return $fallback.MainWindowHandle }
  return [IntPtr]::Zero
}

$hostPid = 0
if ($env:CLANKER_HOST_PID) { [int]::TryParse($env:CLANKER_HOST_PID, [ref]$hostPid) | Out-Null }
$hwnd = Find-HostHwnd $hostPid

try {
  while ($null -ne ($line = [Console]::In.ReadLine())) {
    if (-not $line.Trim()) { continue }
    $msg = $line | ConvertFrom-Json
    if ($msg.cmd -eq 'quit') { break }
    if ($hwnd -eq [IntPtr]::Zero) { $hwnd = Find-HostHwnd $hostPid }
    [ClankerTaskbar]::Apply($hwnd, [string]$msg.state, [int]$msg.count)
  }
} finally {
  if ($hwnd -ne [IntPtr]::Zero) { [ClankerTaskbar]::Apply($hwnd, "idle", 0) }
}
`;

function resolveLinuxDesktopUri(appName = 'Visual Studio Code', { existsSync = fs.existsSync, homeDir = os.homedir() } = {}) {
  const lower = String(appName || '').toLowerCase();
  const candidates = [];
  if (lower.includes('antigravity')) {
    candidates.push('antigravity-ide.desktop', 'antigravity.desktop', 'antigravity-app.desktop');
  } else if (lower.includes('insiders')) {
    candidates.push('code-insiders.desktop', 'code.desktop');
  } else if (lower.includes('codium')) {
    candidates.push('codium.desktop', 'vscodium.desktop', 'code.desktop');
  } else if (lower.includes('cursor')) {
    candidates.push('cursor.desktop', 'code.desktop');
  } else {
    candidates.push('code.desktop');
  }
  const dirs = [
    path.join(homeDir, '.local', 'share', 'applications'),
    '/usr/share/applications',
    '/var/lib/flatpak/exports/share/applications',
  ];
  for (const name of candidates) {
    for (const dir of dirs) {
      try {
        if (existsSync(path.join(dir, name))) return `application://${name}`;
      } catch { /* ignore */ }
    }
  }
  return `application://${candidates[0]}`;
}

function shortToolName(raw) {
  const clean = String(raw || '').trim().replace(/^mcp__[^_]+__/, '');
  if (!clean) return '';
  return clean.length > 24 ? `${clean.slice(0, 23)}…` : clean;
}

/**
 * Computes the VS Code status bar & OS taskbar state from live ChatRuns and RoutineRuns.
 */
function summarizeActivity({ runs = [], routines = [] } = {}) {
  const approvals = [];
  const running = [];
  const laneChatIds = new Set();

  for (const routine of routines) {
    if (!routine) continue;
    for (const lane of Object.values(routine.lanes || {})) {
      if (lane?.chatId) laneChatIds.add(lane.chatId);
    }
    if (routine.status === 'awaiting_gate_trust') {
      approvals.push({
        chatId: routine.parentChatId,
        title: routine.title || routine.routineId || 'Routine',
        kind: 'gate',
        label: 'Approve shell gate commands',
      });
    } else if (routine.status === 'waiting_conflict') {
      approvals.push({
        chatId: routine.parentChatId,
        title: routine.title || routine.routineId || 'Routine',
        kind: 'conflict',
        label: 'Resolve merge conflict',
      });
    }
  }

  for (const run of runs) {
    if (!run || run.disposed) continue;
    const chatId = run.chat?.id || null;
    const title = String(run.chat?.title || 'Clanker chat').trim() || 'Clanker chat';
    const pendingCount = run.pending?.size || 0;
    const waitingQ = Boolean(run.waitingQuestion);
    if (pendingCount > 0) {
      approvals.push({
        chatId,
        title,
        kind: 'approval',
        label: pendingCount > 1 ? `${pendingCount} tool approvals needed` : 'Tool approval needed',
      });
    } else if (waitingQ) {
      approvals.push({
        chatId,
        title,
        kind: 'question',
        label: 'Waiting for your answer',
      });
    } else if (run.state === 'running' || run.starting) {
      running.push({
        chatId,
        title,
        tool: shortToolName(run.activeToolName),
        isRoutineLane: Boolean(chatId && laneChatIds.has(chatId)),
      });
    }
  }

  for (const routine of routines) {
    if (routine?.status === 'running') {
      const hasLaneRunning = Object.values(routine.lanes || {}).some((l) => l?.chatId && running.some((r) => r.chatId === l.chatId));
      if (!hasLaneRunning) {
        running.push({
          chatId: routine.parentChatId,
          title: routine.title || routine.routineId || 'Routine',
          tool: 'routine',
          isRoutineLane: false,
        });
      }
    }
  }

  if (approvals.length > 0) {
    const text = approvals.length === 1
      ? '$(bell-dot) Clanker · Approval needed'
      : `$(bell-dot) Clanker · ${approvals.length} approvals`;
    const lines = approvals.map((a) => `• ${a.title}: ${a.label}`);
    if (running.length > 0) lines.push(`${running.length} other ${running.length === 1 ? 'agent' : 'agents'} running`);
    return {
      state: 'approval',
      approvals,
      running,
      statusBar: {
        visible: true,
        text,
        warning: true,
        tooltip: `Clanker Controller — Action needed (click to open)\n${lines.join('\n')}`,
        targetChatId: approvals[0].chatId,
      },
      taskbar: {
        state: 'approval',
        count: approvals.length,
        runningCount: running.length,
      },
    };
  }

  if (running.length > 0) {
    let text = '$(loading~spin) Clanker';
    if (running.length === 1 && running[0].tool) {
      text = `$(loading~spin) Clanker · ${running[0].tool}`;
    } else if (running.length > 1) {
      text = `$(loading~spin) Clanker · ${running.length} running`;
    }
    const lines = running.map((r) => `• ${r.title}${r.tool ? ` (${r.tool})` : ''}`);
    return {
      state: 'running',
      approvals,
      running,
      statusBar: {
        visible: true,
        text,
        warning: false,
        tooltip: `Clanker Controller — Working (click to focus)\n${lines.join('\n')}`,
        targetChatId: running[0].chatId,
      },
      taskbar: {
        state: 'running',
        count: 0,
        runningCount: running.length,
      },
    };
  }

  return {
    state: 'idle',
    approvals,
    running,
    statusBar: {
      visible: false,
      text: '',
      warning: false,
      tooltip: '',
      targetChatId: null,
    },
    taskbar: {
      state: 'idle',
      count: 0,
      runningCount: 0,
    },
  };
}

/**
 * Manages the lazy persistent OS taskbar helper (Linux Unity D-Bus / Windows ITaskbarList3).
 * Never spawns anything until an agent runs or requests approval, and exits cleanly when idle.
 */
function createTaskbarBridge({
  platform = process.platform,
  appName = 'Visual Studio Code',
  pid = process.pid,
  spawnFn = spawn,
  enabled = () => true,
  existsSync = fs.existsSync,
  homeDir = os.homedir(),
  idleExitMs = 2500,
  logger = null,
} = {}) {
  const supported = platform === 'linux' || platform === 'win32';
  const appUri = platform === 'linux' ? resolveLinuxDesktopUri(appName, { existsSync, homeDir }) : null;
  let child = null;
  let disabledByError = false;
  let disposed = false;
  let idleTimer = null;
  let lastPayloadKey = '';

  function stopChild() {
    clearTimeout(idleTimer);
    idleTimer = null;
    if (!child) return;
    const proc = child;
    child = null;
    try {
      if (proc.stdin && !proc.stdin.destroyed) {
        proc.stdin.write(`${JSON.stringify({ cmd: 'quit' })}\n`);
        proc.stdin.end();
      }
    } catch { /* ignore */ }
    const killTimer = setTimeout(() => {
      try { proc.kill(); } catch { /* ignore */ }
    }, 600);
    killTimer.unref?.();
  }

  function ensureChild() {
    if (child || disposed || disabledByError || !supported) return child;
    try {
      if (platform === 'linux') {
        child = spawnFn('python3', ['-u', '-c', LINUX_DBUS_BRIDGE], {
          stdio: ['pipe', 'ignore', 'ignore'],
          env: { ...process.env },
        });
      } else if (platform === 'win32') {
        child = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', WIN32_TASKBAR_BRIDGE], {
          stdio: ['pipe', 'ignore', 'ignore'],
          windowsHide: true,
          env: { ...process.env, CLANKER_HOST_PID: String(pid) },
        });
      }
      child?.unref?.();
      child?.on('error', (err) => {
        disabledByError = true;
        child = null;
        logger?.warn?.('taskbar-status', 'OS taskbar helper unavailable:', err?.message || err);
      });
      child?.on('exit', () => {
        child = null;
      });
    } catch (err) {
      disabledByError = true;
      child = null;
      logger?.warn?.('taskbar-status', 'OS taskbar helper spawn failed:', err?.message || err);
    }
    return child;
  }

  function update(taskbarState) {
    if (disposed || !supported) return;
    const isEnabled = typeof enabled === 'function' ? Boolean(enabled()) : Boolean(enabled);
    const effective = isEnabled
      ? { state: taskbarState?.state || 'idle', count: Number(taskbarState?.count) || 0 }
      : { state: 'idle', count: 0 };
    const payload = {
      state: effective.state,
      count: effective.count,
      ...(appUri ? { appUri } : {}),
    };
    const key = JSON.stringify(payload);
    if (key === lastPayloadKey) return;
    lastPayloadKey = key;

    if (effective.state === 'idle') {
      if (!child) return; // never spawn just to send idle
      try {
        if (child.stdin && !child.stdin.destroyed) child.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch { /* ignore */ }
      clearTimeout(idleTimer);
      idleTimer = setTimeout(stopChild, idleExitMs);
      idleTimer.unref?.();
      return;
    }

    clearTimeout(idleTimer);
    idleTimer = null;
    const proc = ensureChild();
    if (!proc?.stdin || proc.stdin.destroyed) return;
    try {
      proc.stdin.write(`${JSON.stringify(payload)}\n`);
    } catch { /* ignore */ }
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    lastPayloadKey = '';
    stopChild();
  }

  return {
    appUri,
    supported,
    update,
    dispose,
    get active() { return Boolean(child); },
  };
}

module.exports = {
  resolveLinuxDesktopUri,
  summarizeActivity,
  createTaskbarBridge,
};
