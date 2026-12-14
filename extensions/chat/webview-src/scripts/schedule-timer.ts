// The composer clock's scheduling modes (styles: schedule-timer.css). Clicking the clock steps through three ways to
// send a prompt later, then off:
//   reset     when the usage resets (the default: a pill that shows what it is waiting for)
//   timer     after a delay, set on a vertical bar
//   calendar  at a chosen day and time
// Clicking or hovering the clock opens a menu above the composer, fused to it like the model picker's, with the picker for the current mode. The mode the last scheduled
// prompt used is the one the next click starts with (main.js saves it). Everything is mouse-driven and live: every
// change applies at once, leaving the pill closes it. Loaded before main.js, which owns arming and the task itself.
(() => {
  type ScheduleMode = 'reset' | 'timer' | 'calendar';

  interface ScheduleUsageWindow {
    key: string;
    name: string;
    remaining: number | null;
    resetsAt: number | null;
  }

  interface ScheduleTimerOptions {
    button: HTMLElement;
    composer: HTMLElement;
    menu: HTMLElement;
    placeMenu: (centerX: number) => void;
    setMenuOpen: (open: boolean) => void;
    preferred?: string;
    usage: () => { windows: ScheduleUsageWindow[] };
    onChange: (mode: ScheduleMode | null) => void;
  }

  const STEPS = [15, 30, 45, 60, 90, 120, 180, 240, 360, 480, 720, 1440]; // minutes
  const COLUMNS = 4; // the delay buttons: four to a row, so three rows hold every step
  const MODES: ScheduleMode[] = ['reset', 'timer', 'calendar'];
  const TITLES: Record<ScheduleMode, string> = { reset: 'Usage reset', timer: 'Send after', calendar: 'Calendar' };
  const prefs = window.TIME_PREFS || {};
  const cycle = ({ '24h': 'h23', '12h': 'h12' } as const)[prefs.timeFormat || '24h'];
  const clock = (date: Date): string => date.toLocaleTimeString(prefs.locale, { hour: '2-digit', minute: '2-digit', ...(cycle ? { hourCycle: cycle } : {}) });
  const pad = (n: number): string => String(n).padStart(2, '0');
  const stepName = (min: number): string => (min < 60 ? `${min} min` : `${min / 60} ${min === 60 ? 'hour' : 'hours'}`);
  const stepChip = (min: number): string => (min < 60 ? `${min} min` : `${min / 60} h`); // the short form on the picker's buttons
  const startOfDay = (date: Date | number): Date => new Date(new Date(date).setHours(0, 0, 0, 0));
  const dayOffset = (date: Date, now = new Date()): number => Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / 864e5);
  const dayName = (date: Date): string => {
    const offset = dayOffset(date);
    return offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : date.toLocaleDateString(prefs.locale, { weekday: 'short', day: 'numeric', month: 'short' });
  };
  const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, html = ''): HTMLElementTagNameMap[K] => Object.assign(document.createElement(tag), { className, innerHTML: html });
  const btn = (className: string, html: string, label?: string): HTMLButtonElement => { const b = el('button', className, html); b.type = 'button'; if (label) b.setAttribute('aria-label', label); return b; };
  const svg = (paths) => `<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
  const ICON = {
    prev: svg('<path d="M9.5 4 5.5 8l4 4"/>'),
    next: svg('<path d="M6.5 4l4 4-4 4"/>'),
  };
  /** 3:43:14 or 43:14; days beyond a day as "5d 2h". */
  function countdown(ms) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    if (s >= 86400) return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
    return s >= 3600 ? `${Math.floor(s / 3600)}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}` : `${Math.floor(s / 60)}:${pad(s % 60)}`;
  }

  /** Press once to step, hold to keep stepping. */
  function holdRepeat(button, step) {
    let delay; let timer;
    const stop = () => { clearTimeout(delay); clearInterval(timer); };
    button.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      step();
      delay = setTimeout(() => { timer = setInterval(step, 70); }, 380);
    });
    for (const type of ['pointerup', 'pointerleave', 'pointercancel']) button.addEventListener(type, stop);
  }

  /**
   * @param {{ button: HTMLElement, composer: HTMLElement, menu: HTMLElement (a .model-menu on the upper glass slab), placeMenu: (centerX: number) => void, setMenuOpen: (open: boolean) => void, preferred?: string, usage: () => { windows: { key: string, name: string, remaining: number|null, resetsAt: number|null }[] }, onChange: () => void }} options
   */
  window.initScheduleTimer = ({ button, composer, menu, placeMenu, setMenuOpen, preferred = 'reset', usage, onChange }: ScheduleTimerOptions) => {
    let mode: ScheduleMode | null = null; // null: off (the prompt just sends)
    let base: ScheduleMode = MODES.includes(preferred as ScheduleMode) ? (preferred as ScheduleMode) : 'reset'; // the mode a click from "off" starts with
    let resetKey = '5h'; // which limit the reset mode waits for
    let index = STEPS.indexOf(120); // the bar's step: two hours to begin with, so the bar is never empty and shows it can be moved
    let sel: { day: Date; h: number; m: number } | null = null; // calendar: { day, h, m }
    let viewMonth: Date | null = null;
    let at: number | null = null; // calendar: the chosen moment, ms
    let open = false;
    let leaveTimer;
    let ticker;

    // ---- markup: one card in the composer's upper menu (the host owns the menu and its glass): a title (wide modes), the picker, a note
    const pill = el('div', 'timer-card');
    const head = el('div', 'timer-head');
    const title = el('div', 'timer-title');
    const offBtn = btn('timer-off', 'Off', 'Turn off scheduling');
    offBtn.title = 'Remove schedule';
    offBtn.addEventListener('click', () => { clear(); onChange(null); });
    head.append(title, offBtn);
    const body = el('div', 'timer-body');

    // Timer: every delay is a button. A row of plain choices needs no drag and no hint that it can be dragged: you see
    // the options, one is lit, a click picks it (arrow keys and the wheel step through them as well).
    const chips = el('div', 'timer-chips');
    chips.setAttribute('role', 'radiogroup');
    chips.setAttribute('aria-label', 'Send after');
    const chipButtons = STEPS.map((minutes, i) => {
      const chip = btn('timer-chip', stepChip(minutes));
      chip.setAttribute('role', 'radio');
      chip.title = stepName(minutes);
      chip.addEventListener('click', () => setStep(i));
      return chip;
    });
    chips.append(...chipButtons);

    const windowsView = el('div', 'timer-windows');
    const note = el('div', 'timer-note');

    const monthTitle = el('span', 'timer-month');
    const prev = btn('timer-nav', ICON.prev, 'Previous month');
    const next = btn('timer-nav', ICON.next, 'Next month');
    const weekdays = el('div', 'timer-weekdays');
    const monday = new Date(2024, 0, 1); // a Monday: the week starts there
    for (let i = 0; i < 7; i++) weekdays.append(el('span', '', new Date(monday.getTime() + i * 864e5).toLocaleDateString(prefs.locale, { weekday: 'narrow' })));
    const days = el('div', 'timer-days');
    const calTime = timeRow();
    const calendar = el('div', 'timer-calendar');
    const monthBar = el('div', 'timer-monthbar');
    monthBar.append(prev, monthTitle, next);
    calendar.append(monthBar, weekdays, days, calTime.row);

    const foot = el('div', 'timer-foot');
    foot.append(note);
    body.append(chips, windowsView, calendar);
    pill.append(head, body, foot);
    menu.append(pill);

    /** ‹ 14 › : ‹ 35 › — the wheel over a number steps it too. */
    function timeRow() {
      const row = el('div', 'timer-time');
      const make = (unit) => {
        const value = el('span', 'timer-num');
        const down = btn('timer-nav', ICON.prev, `Earlier ${unit}`);
        const up = btn('timer-nav', ICON.next, `Later ${unit}`);
        const group = el('div', 'timer-field');
        group.append(down, value, up);
        const bump = (dir) => nudge(unit === 'hour' ? dir * 60 : dir);
        holdRepeat(down, () => bump(-1));
        holdRepeat(up, () => bump(1));
        group.addEventListener('wheel', (event) => { event.preventDefault(); bump(event.deltaY < 0 ? 1 : -1); }, { passive: false });
        return { group, value };
      };
      const hour = make('hour');
      const minute = make('minute');
      row.append(hour.group, el('b', '', ':'), minute.group);
      return { row, hour: hour.value, minute: minute.value };
    }

    // ---- the clock's label width: reserved for the widest label of the mode (timer, calendar), measured once
    const probe = el('span', 'schedule-probe');
    probe.setAttribute('aria-hidden', 'true');
    button.append(probe);
    const reserved = {};
    function labelWidth(labels) {
      return Math.ceil(Math.max(...labels.map((text) => { probe.textContent = text; return probe.getBoundingClientRect().width; })));
    }
    function reserveLabel() {
      const labels = { timer: () => STEPS.map(stepName), calendar: () => { const late = new Date(2024, 0, 1, 23, 59); return [clock(late), ...Array.from({ length: 7 }, (_, i) => `${new Date(2024, 0, 1 + i).toLocaleDateString(prefs.locale, { weekday: 'short' })} ${clock(late)}`)]; } }[mode];
      if (!labels) { button.style.removeProperty('--time-w'); return; }
      reserved[mode] ??= labelWidth(labels());
      button.style.setProperty('--time-w', `${reserved[mode]}px`);
    }

    // ---- what each mode holds
    const windows = () => usage().windows;
    const chosenWindow = () => windows().find((w) => w.key === resetKey) || windows()[0] || null;

    function render() {
      button.dataset.mode = mode || 'off';
      reserveLabel();
      pill.dataset.mode = mode || 'off';
      title.textContent = TITLES[mode] || '';
      offBtn.hidden = mode === null;
      chips.hidden = mode !== 'timer';
      windowsView.hidden = mode !== 'reset';
      calendar.hidden = mode !== 'calendar';
      if (mode === 'reset') renderWindows();
      if (mode === 'calendar' && sel) {
        calTime.hour.textContent = pad(sel.h);
        calTime.minute.textContent = pad(sel.m);
        renderMonth();
        note.textContent = at ? `${dayName(new Date(at))} at ${clock(new Date(at))}` : '';
      } else if (mode === 'timer') {
        chipButtons.forEach((chip, i) => { chip.setAttribute('aria-checked', String(i === index)); chip.classList.toggle('is-sel', i === index); chip.tabIndex = i === index ? 0 : -1; });
        const due = new Date(Date.now() + STEPS[index] * 60000); // counted from the moment you send it, so approximate
        note.textContent = `${dayOffset(due) === 0 ? 'Sends' : 'Tomorrow'} ≈ ${clock(due)}`;
      }
    }

    function renderWindows() {
      const list = windows();
      if (windowsView.children.length !== list.length) {
        windowsView.replaceChildren(...list.map((w) => {
          const row = btn('timer-window', '<span class="timer-window-dot"></span><span class="timer-window-name"></span><i class="timer-bar"><b></b></i><span class="timer-window-pct"></span><span class="timer-window-eta"></span>');
          row.dataset.key = w.key;
          row.addEventListener('click', () => { resetKey = w.key; renderWindows(); onChange(mode); });
          return row;
        }));
      }
      const now = Date.now();
      list.forEach((w, i) => {
        const row = windowsView.children[i] as HTMLElement;
        const pct = typeof w.remaining === 'number' ? clamp(Math.round(w.remaining), 0, 100) : null;
        row.classList.toggle('is-sel', w.key === resetKey);
        row.classList.toggle('is-low', pct !== null && pct <= 20);
        row.setAttribute('aria-pressed', String(w.key === resetKey));
        row.style.setProperty('--pct', String(pct ?? 0));
        row.querySelector('.timer-window-name').textContent = w.name;
        row.querySelector('.timer-window-pct').textContent = pct === null ? '—' : `${pct}%`;
        row.querySelector('.timer-window-eta').textContent = w.resetsAt ? countdown(w.resetsAt * 1000 - now) : '';
      });
      const chosen = chosenWindow();
      note.textContent = chosen?.resetsAt ? `Sends ${dayOffset(new Date(chosen.resetsAt * 1000)) === 0 ? 'at' : `${dayName(new Date(chosen.resetsAt * 1000))} at`} ${clock(new Date(chosen.resetsAt * 1000))}` : 'Sends when the limit resets';
    }

    function commit() { render(); place(); onChange(mode); }

    // ---- timer buttons
    function setStep(nextIndex) {
      nextIndex = clamp(nextIndex, 0, STEPS.length - 1);
      if (nextIndex === index) return;
      index = nextIndex;
      commit();
    }
    let lastWheel = 0;
    chips.addEventListener('wheel', (event) => {
      event.preventDefault();
      if (event.timeStamp - lastWheel > 40) setStep(index + (event.deltaY < 0 ? -1 : 1));
      lastWheel = event.timeStamp;
    }, { passive: false });
    chips.addEventListener('keydown', (event) => {
      const target = { ArrowRight: index + 1, ArrowLeft: index - 1, ArrowDown: index + COLUMNS, ArrowUp: index - COLUMNS, Home: 0, End: STEPS.length - 1 }[event.key];
      if (target === undefined) return;
      event.preventDefault();
      setStep(target);
      chipButtons[index].focus();
    });

    // ---- calendar
    function initSel() {
      const start = at ? new Date(at) : new Date(Math.ceil((Date.now() + 36e5) / 3e5) * 3e5); // an hour ahead, on a five
      sel = { day: startOfDay(start), h: start.getHours(), m: start.getMinutes() };
      at = start.getTime();
      viewMonth = new Date(sel.day.getFullYear(), sel.day.getMonth(), 1);
    }
    /** The chosen day and time; never a moment already gone (then the next free five minutes). */
    function apply() {
      let moment = new Date(sel.day);
      moment.setHours(sel.h, sel.m, 0, 0);
      if (moment.getTime() <= Date.now()) moment = new Date(Math.ceil((Date.now() + 6e4) / 3e5) * 3e5);
      Object.assign(sel, { day: startOfDay(moment), h: moment.getHours(), m: moment.getMinutes() });
      at = moment.getTime();
      commit();
    }
    function nudge(minutes) {
      const total = (((sel.h * 60 + sel.m + minutes) % 1440) + 1440) % 1440;
      sel.h = Math.floor(total / 60);
      sel.m = total % 60;
      apply();
    }
    function renderMonth() {
      const now = new Date();
      monthTitle.textContent = viewMonth.toLocaleDateString(prefs.locale, { month: 'long', year: 'numeric' });
      prev.disabled = viewMonth <= new Date(now.getFullYear(), now.getMonth(), 1);
      const lead = (viewMonth.getDay() + 6) % 7;
      days.replaceChildren(...Array.from({ length: 42 }, (_, i) => {
        const day = new Date(viewMonth.getFullYear(), viewMonth.getMonth(), 1 - lead + i);
        const cell = btn('timer-day', String(day.getDate()));
        cell.disabled = day < startOfDay(now);
        cell.classList.toggle('is-other', day.getMonth() !== viewMonth.getMonth());
        cell.classList.toggle('is-today', dayOffset(day) === 0);
        cell.classList.toggle('is-sel', day.getTime() === sel.day.getTime());
        cell.addEventListener('click', () => { sel.day = day; viewMonth = new Date(day.getFullYear(), day.getMonth(), 1); apply(); });
        return cell;
      }));
    }
    const shiftMonth = (dir) => { viewMonth = new Date(viewMonth.getFullYear(), viewMonth.getMonth() + dir, 1); renderMonth(); };
    prev.addEventListener('click', () => shiftMonth(-1));
    next.addEventListener('click', () => shiftMonth(1));
    days.addEventListener('wheel', (event) => { event.preventDefault(); if (!(event.deltaY < 0 && prev.disabled)) shiftMonth(event.deltaY < 0 ? -1 : 1); }, { passive: false });

    // ---- modes
    function select(nextMode) {
      mode = nextMode;
      if (mode === 'calendar' && !sel) initSel();
      render();
      place();
      requestAnimationFrame(place); // once the clock has taken its new width
      if (open && mode === 'reset') startTicker(); else stopTicker();
    }
    /** One click on the clock: off -> the mode last used -> the others in turn -> off. Returns the new mode, null for off. */
    function advance() {
      const order = [base, ...MODES.filter((m) => m !== base)];
      const nextIndex = mode === null ? 0 : order.indexOf(mode) + 1;
      select(nextIndex >= order.length ? null : order[nextIndex]);
      if (mode) show(); else hide();
      return mode;
    }
    const startTicker = () => { stopTicker(); ticker = setInterval(() => { if (mode === 'reset') renderWindows(); }, 1000); };
    const stopTicker = () => { clearInterval(ticker); ticker = null; };

    // ---- placement: the menu rests on the composer's top edge, centred over the clock (the host clamps it into the column)
    function place() {
      if (!open) return;
      const box = button.getBoundingClientRect();
      placeMenu(box.left + box.width / 2);
    }
    const resizeObserver = new ResizeObserver(place);
    for (const target of [composer, button]) resizeObserver.observe(target);

    function show() {
      clearTimeout(leaveTimer);
      if (open || mode === null) return; // off: nothing to pick
      open = true;
      button.classList.add('is-timer-open');
      place();
      render();
      setMenuOpen(true);
      if (mode === 'reset') startTicker();
    }
    function hide() {
      if (!open) return;
      open = false;
      stopTicker();
      button.classList.remove('is-timer-open');
      setMenuOpen(false);
    }
    button.addEventListener('mouseenter', show);
    // The menu sits a composer's height above the clock, so the pointer needs a moment to get there.
    button.addEventListener('mouseleave', () => { leaveTimer = setTimeout(hide, 450); });
    menu.addEventListener('mouseenter', () => clearTimeout(leaveTimer));
    menu.addEventListener('mouseleave', () => { leaveTimer = setTimeout(hide, 350); });
    button.addEventListener('keydown', (event) => { if (event.key === 'ArrowUp' && mode === 'timer') { event.preventDefault(); show(); chipButtons[index].focus(); } });
    menu.addEventListener('keydown', (event) => { if (event.key === 'Escape') { event.stopPropagation(); hide(); button.focus(); } });

    /** Back to off, and forget the chosen moment (the bar keeps its step). */
    function clear() {
      mode = null;
      sel = null;
      at = null;
      stopTicker();
      render();
      hide();
    }

    render();
    return {
      get mode() { return mode; },
      get resetWindow() { return resetKey; },
      advance,
      select,
      /** Hydrates the picker from an existing scheduled task so editing displays and lets the user remove/adjust it. */
      load(schedule, now = Date.now()) {
        if (schedule?.dispatchTrigger === 'quota-reset') {
          resetKey = schedule.resetWindow === '7d' ? '7d' : '5h';
          sel = null;
          at = null;
          select('reset');
          return true;
        }
        const atMs = Date.parse(schedule?.dispatchTime || '');
        if (schedule?.dispatchTrigger === 'fixed-time' && Number.isFinite(atMs) && atMs > now) {
          const start = new Date(atMs);
          at = atMs;
          sel = { day: startOfDay(start), h: start.getHours(), m: start.getMinutes() };
          viewMonth = new Date(sel.day.getFullYear(), sel.day.getMonth(), 1);
          select('calendar');
          return true;
        }
        clear();
        return false;
      },
      /** The mode the next click from "off" starts with (the one the last scheduled prompt used). */
      setPreferred(nextMode) { if (MODES.includes(nextMode)) base = nextMode; },
      /** The button's label for what is chosen: "1 hour", "Fri 21:30", the countdown to the reset. Empty when nothing shows. */
      short(now = Date.now()) {
        if (mode === 'timer') return stepName(STEPS[index]);
        if (mode === 'calendar' && at) { const date = new Date(at); return dayOffset(date) === 0 ? clock(date) : `${date.toLocaleDateString(prefs.locale, { weekday: 'short' })} ${clock(date)}`; }
        if (mode === 'reset') { const w = chosenWindow(); return w?.resetsAt ? countdown(w.resetsAt * 1000 - now) : ''; }
        return '';
      },
      /** "at 21:30", "tomorrow at 09:30", "on Fri 3 Oct at 09:30" for sentences; for the reset, what it waits for. */
      describe() {
        if (mode === 'reset') return resetKey === '7d' ? 'when its weekly limit resets' : '';
        const when = this.resolve();
        if (!when) return '';
        const date = new Date(when);
        const offset = dayOffset(date);
        return `${offset === 0 ? '' : offset === 1 ? 'tomorrow ' : `on ${dayName(date)} `}at ${clock(date)}`;
      },
      /** When it should fire, in ms: a delay counts from now (so it starts when the prompt is sent); null for the usage reset. */
      resolve(now = Date.now()) {
        if (mode === 'timer') return now + STEPS[index] * 60000;
        if (mode === 'calendar' && at) return Math.max(at, now + 1000);
        return null;
      },
      /** Back to off, and forget the chosen moment (the bar keeps its step). */
      clear,
    };
  };
})();
