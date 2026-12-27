/**
 * Runs `work` at once on the first request and folds the requests of a burst into one later run. The pause between runs
 * grows with what a run costs, so work that takes 200 ms on a large history cannot fill the extension host's thread.
 */
const IDLE_SHARE = 4; // a run is followed by at least four times its own duration of free time

function coalesce(work: () => void, { minGapMs = 50, maxGapMs = 2000, now = () => performance.now() }: { minGapMs?: number; maxGapMs?: number; now?: () => number } = {}) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextAt = 0;
  let disposed = false;
  const run = () => {
    timer = null;
    const started = now();
    try { work(); } finally {
      const ended = now();
      nextAt = ended + Math.min(maxGapMs, Math.max(minGapMs, (ended - started) * IDLE_SHARE));
    }
  };
  return {
    request() {
      if (disposed || timer) return;
      const wait = nextAt - now();
      if (wait <= 0) { run(); return; }
      timer = setTimeout(run, wait);
      timer.unref?.();
    },
    dispose() { disposed = true; if (timer) clearTimeout(timer); timer = null; },
  };
}

module.exports = { coalesce };
