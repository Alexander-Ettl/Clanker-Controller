/** The guide stays fixed. The two outer tracks always share the remaining space. */
export function setupChatResize(panes: HTMLElement) {
  const edges = panes.querySelectorAll<HTMLElement>('.chat-edge');
  const frame = panes.querySelector<HTMLIFrameElement>('iframe')!;
  const label = panes.querySelector<HTMLElement>('.chat-width')!;
  const min = 320;
  const maxWidth = () => Math.floor(panes.getBoundingClientRect().width) - 2 * edges[0].offsetWidth;
  const reset = () => panes.style.removeProperty('--chat-width');
  const setWidth = (width: number, max: number) => {
    const next = Math.max(min, Math.min(max, Math.round(width)));
    panes.style.setProperty('--chat-width', next + 'px');
  };

  // Measure only at the beginning of a drag. A pointer event writes the new track
  // immediately, without a layout read, timer or extra animation frame in the path.
  let drag: { edge: HTMLElement; id: number; x: number; width: number; max: number; direction: number } | undefined;
  function finish() {
    if (!drag) return;
    const {edge, id} = drag;
    drag = undefined;
    panes.classList.remove('resizing');
    if (edge.hasPointerCapture(id)) edge.releasePointerCapture(id);
  }
  function move(event: PointerEvent) {
    if (!drag || drag.id !== event.pointerId) return;
    // Moving either edge by one pixel moves its mirror by one in the opposite direction.
    setWidth(drag.width + 2 * drag.direction * (event.clientX - drag.x), drag.max);
  }
  for (const edge of edges) {
    const direction = edge.dataset.side === 'left' ? -1 : 1;
    edge.addEventListener('pointerdown', event => {
      if (drag || event.button !== 0 || !event.isPrimary) return;
      edge.setPointerCapture(event.pointerId);
      drag = {edge, id:event.pointerId, x:event.clientX, width:frame.getBoundingClientRect().width, max:maxWidth(), direction};
      panes.classList.add('resizing');
    });
    if ('onpointerrawupdate' in window) edge.addEventListener('pointerrawupdate', move as EventListener);
    else edge.addEventListener('pointermove', move);
    edge.addEventListener('pointerup', event => {
      if (event.pointerId === drag?.id) { move(event); finish(); }
    });
    for (const name of ['pointercancel', 'lostpointercapture'] as const) {
      edge.addEventListener(name, event => { if (event.pointerId === drag?.id) finish(); });
    }
    edge.addEventListener('dblclick', reset);
    edge.addEventListener('keydown', event => {
      const max = maxWidth();
      if (event.key === 'Enter') reset();
      else if (event.key === 'Home') setWidth(min, max);
      else if (event.key === 'End') setWidth(max, max);
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        const step = event.shiftKey ? 1 : 10;
        setWidth(frame.clientWidth + direction * (event.key === 'ArrowLeft' ? -step : step), max);
      } else return;
      event.preventDefault();
      event.stopPropagation();
    });
  }
  window.addEventListener('blur', finish);
  window.addEventListener('resize', finish);

  // The actual frame width also changes on window resize and reset.
  const metrics = new ResizeObserver(() => {
    const width = frame.clientWidth;
    if (!width || !edges[0].offsetWidth) return;
    const max = maxWidth();
    label.textContent = width + ' px';
    for (const edge of edges) {
      edge.setAttribute('aria-valuemin', String(min));
      edge.setAttribute('aria-valuemax', String(max));
      edge.setAttribute('aria-valuenow', String(width));
      edge.setAttribute('aria-valuetext', width + ' pixels');
    }
  });
  metrics.observe(panes);
  metrics.observe(frame);
}
