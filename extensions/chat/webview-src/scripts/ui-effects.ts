/* Shared visual-effects policy for the whole chat webview. */
(() => {
  'use strict';
  const page = document.documentElement;
  const systemMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const motion = new EventTarget() as ClankerReducedMotionTarget;
  const enabled = (): boolean => page.hasAttribute('data-reduced-effects');
  Object.defineProperty(motion, 'matches', { get: () => enabled() || systemMotion.matches });
  systemMotion.addEventListener('change', () => motion.dispatchEvent(new Event('change')));

  function apply(value: boolean): void {
    if (enabled() === value) return;
    page.toggleAttribute('data-reduced-effects', value);
    if (value) {
      // CSS finishes on its own. Cancel any already-running programmatic effects.
      for (const animation of document.getAnimations()) {
        if (!(animation instanceof CSSAnimation || animation instanceof CSSTransition)) animation.cancel();
      }
    }
    motion.dispatchEvent(new Event('change'));
    document.dispatchEvent(new Event('clanker-effects'));
  }

  window.ClankerEffects = { enabled, motion };
  window.addEventListener('message', ({ data }) => {
    if (data?.type === 'reducedEffects' && typeof data.enabled === 'boolean') apply(data.enabled);
  });
})();
