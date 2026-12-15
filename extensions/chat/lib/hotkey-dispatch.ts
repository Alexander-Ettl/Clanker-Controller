'use strict';

// Single choke-point dispatcher for all dictation hotkey triggers (editor command, Windows listener, Linux
// GlobalShortcuts portal, Linux Unix socket). Handles cross-source 250ms deduplication, per-source Hold eligibility,
// and an armed Live Test probe that verifies key delivery without activating the microphone (VOICE-01).

const { createHotkeyHandlers } = require('./voice-hotkey.ts');

const DEDUPE_MS = 250;
const DEFAULT_PROBE_MS = 15000;

function createHotkeyDispatcher({ mode, isRecording, begin, finish, cancel, now = Date.now }: Record<string, any> = {}) {
  const holdHandlers = createHotkeyHandlers({ mode, isRecording, begin, finish, cancel, now });
  const toggleHandlers = createHotkeyHandlers({ mode: () => 'toggle', isRecording, begin, finish, cancel, now });

  let lastAcceptedDownAt = -Infinity;
  let lastAcceptedSource = null;
  let activeHoldSource = null;
  let probe = null; // { id, until, timer, onHit, onExpire, swallowed: Set<string> }
  const swallowedAfterExpiry = new Set();

  function stopProbe({ expired = false } = {}) {
    if (!probe) return false;
    const prev = probe;
    probe = null;
    clearTimeout(prev.timer);
    if (expired) prev.onExpire?.(prev.id);
    return true;
  }

  function armProbe({ id = `probe-${now()}`, ttlMs = DEFAULT_PROBE_MS, onHit, onExpire }: Record<string, any> = {}) {
    if (isRecording?.()) return { ok: false, error: 'Finish the current dictation first.' };
    stopProbe();
    swallowedAfterExpiry.clear();
    const entry = {
      id,
      until: now() + ttlMs,
      onHit,
      onExpire,
      swallowed: new Set(),
      timer: setTimeout(() => { if (probe === entry) stopProbe({ expired: true }); }, ttlMs),
    };
    entry.timer.unref?.();
    probe = entry;
    return { ok: true, id, until: entry.until };
  }

  /**
   * Routes a trigger edge.
   * `source`: 'editor' | 'webview' | 'windows' | 'portal' | 'socket'
   * `phase`: 'down' | 'up'
   */
  function dispatch(source, phase = 'down', { supportsHold = source === 'windows' || source === 'portal' || source === 'webview' } = {}) {
    const t = now();
    if (probe && t > probe.until) stopProbe({ expired: true });

    if (probe) {
      if (phase === 'down') {
        probe.swallowed.add(source);
        swallowedAfterExpiry.add(source);
      } else if (phase === 'up') {
        probe.swallowed.delete(source);
        swallowedAfterExpiry.delete(source);
      }
      probe.onHit?.({ id: probe.id, source, phase, at: t });
      return { handled: 'probe', source, phase };
    }

    // Ignore trailing key-up belonging to a key-down that was swallowed during an expired test probe.
    if (phase === 'up' && swallowedAfterExpiry.has(source)) {
      swallowedAfterExpiry.delete(source);
      return { handled: 'swallowed-up', source, phase };
    }

    if (phase === 'down') {
      // Cross-source dedupe: e.g. Windows/webview/portal listener + VS Code editor command both seeing F9 within 250ms.
      if (lastAcceptedSource && lastAcceptedSource !== source && t - lastAcceptedDownAt < DEDUPE_MS) {
        // If a toggle-only source ('editor') beat a hold-capable source ('webview'/'portal'/'windows') by a few ms,
        // upgrade the in-flight recording to Hold so releasing the key stops dictation cleanly.
        if (supportsHold && !activeHoldSource && mode?.() === 'hold') {
          activeHoldSource = source;
          holdHandlers.adoptDown?.(lastAcceptedDownAt);
        }
        return { handled: 'deduped', source, phase };
      }
      lastAcceptedDownAt = t;
      lastAcceptedSource = source;
      if (supportsHold && mode?.() === 'hold') {
        activeHoldSource = source;
        holdHandlers.onDown();
      } else {
        activeHoldSource = null;
        toggleHandlers.onDown();
      }
      return { handled: 'action', source, phase };
    }

    if (phase === 'up') {
      if (!supportsHold || mode?.() !== 'hold') return { handled: 'ignored', source, phase };
      if (activeHoldSource && activeHoldSource !== source) return { handled: 'ignored', source, phase };
      activeHoldSource = null;
      void holdHandlers.onUp();
      return { handled: 'action', source, phase };
    }

    return { handled: 'ignored', source, phase };
  }

  return {
    dispatch,
    armProbe,
    stopProbe,
    isProbing: () => Boolean(probe),
    dispose: () => stopProbe(),
  };
}

module.exports = { createHotkeyDispatcher, DEDUPE_MS, DEFAULT_PROBE_MS };
