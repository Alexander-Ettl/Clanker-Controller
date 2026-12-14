/**
 * Loaded first in the chat webview: sends uncaught errors, rejected promises and console.error/warn to the
 * extension's log (lib/log.js), so the Logs popup shows what went wrong when a button does nothing. Each click is
 * logged at debug level too, and an error that follows a click within a few seconds names that click.
 *
 * A webview may acquire the VS Code API only once, so this takes it and hands the same object to the later scripts.
 */
(function () {
  'use strict';
  if (typeof acquireVsCodeApi !== 'function') return;
  const api = acquireVsCodeApi();
  window.acquireVsCodeApi = () => api;

  interface ClickContext {
    label: string;
    time: number;
  }

  interface LongAnimationFrameScript {
    invoker?: string;
    invokerType?: string;
    sourceFunctionName?: string;
    sourceURL?: string;
    sourceCharPosition?: number;
    duration: number;
  }

  interface LongAnimationFrameEntry extends PerformanceEntry {
    styleAndLayoutStart?: number;
    renderStart?: number;
    scripts?: LongAnimationFrameScript[];
  }

  const CLICK_WINDOW_MS = 4000;
  let lastClick: ClickContext | null = null; // { label, time }
  let sentThisSecond = 0, second = 0; // a render loop that throws on every frame must not flood the host
  let sending = false;

  const describe = (node: any): string => {
    const target = node?.closest?.('button, a, [role="button"], [role="tab"], [role="menuitem"], [role="option"], input, select, label, summary, [data-role]') || node;
    if (!target || target.nodeType !== 1 || target.closest('#logsModal')) return ''; // reading the log is not news
    const text = (target.getAttribute('aria-label') || target.getAttribute('title') || target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    const id = target.id ? `#${target.id}` : '';
    const role = target.dataset?.role ? `[data-role=${target.dataset.role}]` : '';
    const cls = !id && !role && typeof target.className === 'string' && target.className ? `.${target.className.trim().split(/\s+/).slice(0, 2).join('.')}` : '';
    return `${text ? `"${text}" ` : ''}${target.tagName.toLowerCase()}${id}${role}${cls}`;
  };
  const text = (value: unknown): string => {
    if (value instanceof Error) return value.message || value.name;
    if (typeof value === 'string') return value;
    try { return JSON.stringify(value); } catch { return String(value); }
  };

  function report(level: string, source: string, message: unknown, stack = '', details = ''): void {
    if (sending) return; // posting failed and logged again: stop the loop
    const now = Date.now();
    if (Math.floor(now / 1000) !== second) { second = Math.floor(now / 1000); sentThisSecond = 0; }
    if (++sentThisSecond > 20) return;
    if (level !== 'debug' && lastClick && now - lastClick.time < CLICK_WINDOW_MS) {
      details = `${details ? `${details}\n` : ''}${Math.round((now - lastClick.time) / 100) / 10}s after clicking ${lastClick.label}`;
    }
    sending = true;
    try { api.postMessage({ type: 'clientLog', level, source, message: String(message).slice(0, 8000), stack: String(stack || '').slice(0, 8000), details }); } catch { /* the host is gone */ }
    sending = false;
  }
  window.clankerLog = report; // other scripts can log a message of their own: clankerLog('warn', 'voice', 'No microphone')

  window.addEventListener('error', (event) => {
    // The browser's note that a layout observer's reaction was painted a frame later. Nothing failed.
    if (/^ResizeObserver loop (?:completed with undelivered notifications|limit exceeded)/.test(event.message || '')) { event.stopImmediatePropagation(); return; }
    if (event.error || event.message) {
      const where = event.filename ? `${event.filename.split('/').pop()}:${event.lineno}:${event.colno}` : '';
      report('error', 'uncaught', event.error ? text(event.error) : event.message, event.error?.stack || where, where && event.error ? `at ${where}` : '');
    } else if (event.target && event.target !== window) {
      // A resource (image, script, stylesheet) failed to load; these do not bubble, hence the capture listener.
      const node = event.target as HTMLElement & { src?: string; href?: string };
      report('warn', 'resource', `Could not load ${node.tagName?.toLowerCase() || 'resource'}`, '', node.src || node.href || '');
    }
  }, true);
  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    report('error', 'promise', `Unhandled rejection: ${text(reason)}`, reason?.stack || '');
  });

  for (const level of ['error', 'warn']) {
    const original = console[level].bind(console);
    console[level] = (...args) => {
      original(...args);
      const error = args.find(arg => arg instanceof Error);
      report(level, 'console', args.map(text).join(' '), error?.stack || '');
    };
  }

  document.addEventListener('click', (event) => {
    const label = describe(event.target);
    if (!label) return;
    lastClick = { label, time: Date.now() };
    report('debug', 'click', label);
  }, true);

  // A laggy panel names its cause: when long work fills a fifth of a 10 s window, the log gets one warning (at most
  // every 30 s); nothing is sent while the panel keeps up. Top-level pages use the Long Animation Frame API; VS Code
  // webviews live in an iframe where Chromium never emits LoAF entries, so iframes use longtask + timer-drift + an
  // on-demand 1 s rAF/animation snapshot.
  if (typeof PerformanceObserver === 'function' && typeof performance?.now === 'function') {
    const WINDOW_MS = 10000, BUSY_SHARE = 0.2, QUIET_MS = 30000;
    const supported = PerformanceObserver.supportedEntryTypes || [];
    const inIframe = (() => { try { return window.top !== window; } catch { return true; } })();
    const add = (map: Map<string, number>, key: string, value: number): Map<string, number> => map.set(key, (map.get(key) || 0) + value);
    const top = (map: Map<string, number>, unit: string): string => [...map].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([key, value]) => `  ${Math.round(value)}${unit} ${key}`).join('\n');
    const messages = new Map<string, number>();
    window.addEventListener('message', (event) => add(messages, String(event.data?.type || '?'), 1), true);

    if (!inIframe && supported.includes('long-animation-frame')) {
      let start = performance.now(), busy = 0, frames = 0, layout = 0, render = 0, lastReport = -Infinity;
      const scripts = new Map<string, number>();
      new PerformanceObserver((list) => {
        for (const frame of list.getEntries() as LongAnimationFrameEntry[]) {
          const end = frame.startTime + frame.duration;
          busy += frame.duration; frames++;
          if (frame.styleAndLayoutStart) layout += end - frame.styleAndLayoutStart;
          if (frame.renderStart) render += end - frame.renderStart;
          for (const s of frame.scripts || []) {
            add(scripts, `${s.invoker || s.invokerType || '?'}${s.sourceFunctionName ? ` -> ${s.sourceFunctionName}` : ''} (${String(s.sourceURL || '').split('/').pop() || 'inline'}@${s.sourceCharPosition})`, s.duration);
          }
        }
        const now = performance.now(), elapsed = now - start;
        if (elapsed < WINDOW_MS) return;
        if (busy / elapsed >= BUSY_SHARE && now - lastReport >= QUIET_MS) {
          lastReport = now;
          report('warn', 'perf', `Panel busy ${Math.round(busy / elapsed * 100)}% of the last ${Math.round(elapsed / 1000)} s: ${frames} long frames, ${Math.round(render)} ms in the render step (animation frames, then ${Math.round(layout)} ms style/layout)`, '',
            `Scripts by time:\n${top(scripts, ' ms') || '  (none: rendering only)'}\nHost messages:\n${top(messages, 'x') || '  (none)'}`);
        }
        start = now; busy = frames = layout = render = 0; scripts.clear(); messages.clear();
      }).observe({ type: 'long-animation-frame', buffered: true });
    } else if (typeof setInterval === 'function') {
      let start = performance.now(), taskBusy = 0, tasks = 0, maxTask = 0, driftBusy = 0, lastReport = -Infinity, sampling = false;
      const DRIFT_MS = 2000;
      let lastTick = start;
      if (supported.includes('longtask')) {
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            taskBusy += entry.duration; tasks++;
            if (entry.duration > maxTask) maxTask = entry.duration;
          }
        }).observe({ type: 'longtask', buffered: true });
      }
      const runningAnims = (): string => {
        const counts = new Map<string, number>();
        const getAnims = document.getAnimations as ((options?: { subtree?: boolean }) => Animation[]) | undefined;
        for (const a of getAnims?.call(document, { subtree: true }) || []) {
          if (a.playState !== 'running') continue;
          const el = (a.effect as KeyframeEffect | null)?.target;
          const who = el ? `${el.tagName.toLowerCase()}${el.classList?.length ? `.${[...el.classList].slice(0, 2).join('.')}` : ''}` : '?';
          const name = (a as CSSAnimation).animationName || (a as CSSTransition).transitionProperty || 'anim';
          add(counts, `${name} (${who})`, 1);
        }
        return top(counts, 'x') || '  (none)';
      };
      setInterval(() => {
        const now = performance.now();
        const gap = now - lastTick;
        lastTick = now;
        if (document.hidden || gap > 15000) { start = now; taskBusy = tasks = maxTask = driftBusy = 0; messages.clear(); return; }
        if (gap > DRIFT_MS + 40) driftBusy += gap - DRIFT_MS;
        const elapsed = now - start;
        if (elapsed < WINDOW_MS) return;
        const busy = Math.max(taskBusy, driftBusy);
        const snap = { busy, elapsed, tasks, taskBusy, maxTask, driftBusy, msgs: top(messages, 'x') || '  (none)' };
        start = now; taskBusy = tasks = maxTask = driftBusy = 0; messages.clear();
        if (busy / elapsed < BUSY_SHARE || now - lastReport < QUIET_MS || sampling) return;
        lastReport = now;
        sampling = true;
        const rafs = new Map();
        let rafTotal = 0;
        const origRaf = window.requestAnimationFrame;
        if (typeof origRaf === 'function') {
          window.requestAnimationFrame = function sampledRaf(cb) {
            rafTotal++;
            const stack = (new Error().stack || '').split('\n')[2]?.trim().replace(/^at\s+/, '') || cb?.name || 'anon';
            add(rafs, stack.slice(0, 120), 1);
            return origRaf.call(window, cb);
          };
        }
        setTimeout(() => {
          if (origRaf) window.requestAnimationFrame = origRaf;
          sampling = false;
          const nodes = document.getElementsByTagName?.('*').length || 0;
          report('warn', 'perf',
            `Panel busy ${Math.round(snap.busy / snap.elapsed * 100)}% of the last ${Math.round(snap.elapsed / 1000)} s: ${snap.tasks} long tasks (${Math.round(snap.taskBusy)} ms, max ${Math.round(snap.maxTask)} ms), ${Math.round(snap.driftBusy)} ms timer lag, ${rafTotal} rAF/s, ${nodes} DOM nodes`,
            '',
            `rAF callers (1 s sample):\n${top(rafs, 'x') || '  (none)'}\nRunning animations:\n${runningAnims()}\nHost messages:\n${snap.msgs}`);
        }, 1000);
      }, DRIFT_MS);
    }
  }
})();
