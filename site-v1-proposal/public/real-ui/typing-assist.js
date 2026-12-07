/* Composer spelling, grammar and completion controls. The textarea stays the editing surface. */
(() => {
  function element(tag, cls, label = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = label;
    if (tag === 'button') node.type = 'button';
    return node;
  }

  window.mountTypingAssist = ({ input, composer, post, chat, project, menusOpen, toast }) => {
    const mirror = element('div', 'typing-mirror');
    mirror.setAttribute('aria-hidden', 'true');
    const ink = element('div', 'typing-mirror-ink');
    mirror.append(ink);
    input.before(mirror);
    const pills = element('div', 'typing-pills');
    pills.setAttribute('aria-label', 'Typing suggestions');
    pills.hidden = true;
    composer.querySelector('.composer-bar').before(pills);
    const menu = element('div', 'typing-correction');
    menu.setAttribute('popover', 'manual');
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', 'Text corrections');
    document.body.append(menu);
    let prefs = {}, timer, id = 0, draft = '', spelling = [], grammar = [], options = [], target, selected, suggestionsId, composing = false;
    let skip = new Set(), held = false, dismissed = false, visible = false, owner;
    const toasted = new Set();
    const issueKey = (issue, value) => `${issue.start}:${issue.end}:${value.slice(issue.start, issue.end)}`;

    function syncScroll() {
      mirror.style.width = `${input.clientWidth}px`;
      mirror.scrollTop = input.scrollTop;
      mirror.scrollLeft = input.scrollLeft;
    }
    function issues() {
      return [...grammar, ...spelling].sort((a, b) => a.start - b.start || Boolean(a.word) - Boolean(b.word))
        .filter(issue => !skip.has(issueKey(issue, input.value)));
    }
    function hasCompletion() {
      return !composing && !held && !dismissed && !menu.matches(':popover-open') && !menusOpen()
        && options.length && target && draft === input.value && input.selectionStart === draft.length && input.selectionEnd === draft.length;
    }
    const canAccept = () => visible && hasCompletion();
    function paint() {
      const value = input.value;
      const draw = draft === value ? issues() : [];
      let at = 0;
      const nodes = [];
      for (const issue of draw) {
        if (issue.start < at || issue.end > value.length) continue;
        nodes.push(document.createTextNode(value.slice(at, issue.start)));
        const mark = element('span', issue.word ? 'typing-spell' : 'typing-grammar', value.slice(issue.start, issue.end));
        mark.issue = issue;
        nodes.push(mark);
        at = issue.end;
      }
      nodes.push(document.createTextNode(value.slice(at)));
      const active = hasCompletion();
      let ghostFits = false;
      if (active && ['ghost', 'both'].includes(prefs.prediction)) {
        const ghost = options[0].slice(target.prefix.length);
        const line = value.slice(value.lastIndexOf('\n') + 1);
        // Keep the ghost on the same row so it cannot change the textarea's wrapping or scroll height.
        const ctx = document.createElement('canvas').getContext('2d');
        if (ctx) {
          ctx.font = getComputedStyle(input).font;
          const typedWidth = ctx.measureText(line).width;
          ctx.font = `italic ${ctx.font}`;
          if (typedWidth + ctx.measureText(ghost).width < input.clientWidth - 14) {
            nodes.push(element('span', 'typing-ghost', ghost));
            ghostFits = true;
          }
        }
      }
      if (!nodes.length || value.endsWith('\n')) nodes.push(document.createTextNode('\u200b'));
      ink.replaceChildren(...nodes);
      pills.hidden = !active || !['pills', 'both'].includes(prefs.prediction);
      visible = ghostFits || !pills.hidden;
      if (!pills.hidden) {
        const strip = options.map((word, index) => {
          const button = element('button', 'typing-pill', word);
          button.onmousedown = event => event.preventDefault();
          button.onclick = () => accept(word);
          if (!index) button.append(element('kbd', '', 'Tab'));
          return button;
        });
        pills.replaceChildren(...strip);
      } else pills.replaceChildren();
      syncScroll();
    }
    function close(refocus = false) {
      selected = null;
      if (menu.matches(':popover-open')) menu.hidePopover();
      if (refocus) input.focus({ preventScroll: true });
    }
    function replace(start, end, text) {
      close();
      input.focus({ preventScroll: true });
      input.setSelectionRange(start, end);
      if (!document.execCommand('insertText', false, text)) {
        input.setRangeText(text, start, end, 'end');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
    }
    function accept(word) {
      if (!canAccept()) return;
      replace(target.start, draft.length, word + ' ');
    }
    function renderMenu(values = [], loading = false) {
      if (!selected || draft !== input.value) return close();
      const issue = selected;
      const word = draft.slice(issue.start, issue.end);
      const heading = element('div', 'typing-correction-heading', issue.grammar || word);
      const actions = element('div', 'typing-correction-actions');
      const action = (label, run) => {
        const button = element('button', 'typing-correction-action', label);
        button.onclick = run;
        actions.append(button);
      };
      for (const value of values.slice(0, 5)) action(value, () => {
        if (draft === input.value) replace(issue.start, issue.end, value);
      });
      if (issue.word && loading) heading.append(element('small', '', 'Checking suggestions…'));
      if (issue.word) {
        const add = shared => {
          if (draft !== input.value) return close(true);
          post({ type: 'typingAddTerm', chatId: chat(), term: word, shared });
          skip.add(issueKey(issue, draft));
          close(true);
          paint();
        };
        const scope = project();
        if (scope?.id) action(`Add to ${scope.name}`, () => add(false));
        action('Add to all projects', () => add(true));
      }
      action('Ignore once', () => { skip.add(issueKey(issue, draft)); close(true); paint(); });
      menu.replaceChildren(heading, actions);
      menu.querySelector('button')?.focus({ preventScroll: true });
    }
    function open(issue, rect) {
      if (!issue || draft !== input.value) return;
      selected = issue;
      suggestionsId = ++id;
      menu.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - 252))}px`;
      menu.style.bottom = `${Math.max(8, innerHeight - rect.top + 6)}px`;
      if (!menu.matches(':popover-open')) menu.showPopover();
      renderMenu(issue.suggestions, Boolean(issue.word));
      if (issue.word) post({ type: 'typingCheck', id: suggestionsId, chatId: chat(), text: draft, cursor: input.selectionStart, suggest: issue.word });
    }
    function markAt(event) {
      return [...ink.querySelectorAll('span')].find(mark => mark.issue && [...mark.getClientRects()]
        .some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
    }
    function refresh({ keepIgnore = false } = {}) {
      clearTimeout(timer);
      post({ type: 'typingCancel' });
      const current = chat();
      if (current !== owner || (!keepIgnore && !input.value)) { skip = new Set(); owner = current; }
      id++;
      close();
      draft = input.value;
      spelling = []; grammar = []; options = []; target = null;
      dismissed = false;
      paint();
      if (!composing && current && input.value.trim() && (prefs.spelling || prefs.grammar || (prefs.prediction && prefs.prediction !== 'off'))) {
        const request = id;
        timer = setTimeout(() => post({ type: 'typingCheck', id: request, chatId: current, text: draft, cursor: input.selectionStart }), 280);
      }
    }
    input.spellcheck = false;
    input.addEventListener('input', () => refresh());
    input.addEventListener('compositionstart', () => { composing = true; refresh(); });
    input.addEventListener('compositionend', () => { composing = false; refresh(); });
    input.addEventListener('focus', () => { held = false; paint(); });
    input.addEventListener('blur', () => { held = true; paint(); });
    input.addEventListener('scroll', syncScroll);
    input.addEventListener('select', paint);
    input.addEventListener('keyup', paint);
    input.addEventListener('contextmenu', event => {
      const mark = markAt(event);
      if (mark) {
        event.preventDefault();
        open(mark.issue, mark.getBoundingClientRect());
      }
    });
    input.addEventListener('click', event => {
      if (input.selectionStart !== input.selectionEnd) return;
      const mark = markAt(event);
      if (mark) open(mark.issue, mark.getBoundingClientRect());
      else if (selected) close();
    });
    input.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || composing || menusOpen()) return;
      if (event.key === 'Tab' && !event.shiftKey && !event.altKey && !event.ctrlKey && !event.metaKey && canAccept()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        accept(options[0]);
      } else if (event.key === 'Escape' && options.length) {
        dismissed = true;
        paint();
      } else if (event.key === '.' && (event.ctrlKey || event.metaKey) && !event.altKey) {
        const marks = [...ink.querySelectorAll('span')].filter(mark => mark.issue);
        const mark = marks.find(node => node.issue.end >= input.selectionStart) || marks[0];
        if (!mark) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        open(mark.issue, mark.getBoundingClientRect());
      }
    });
    menu.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    });
    document.addEventListener('pointerdown', event => {
      if (selected && event.target !== input && !menu.contains(event.target)) close();
    }, true);
    new ResizeObserver(synchronize).observe(input);
    function synchronize() { paint(); }
    return {
      prefs(next) {
        const changed = JSON.stringify(prefs) !== JSON.stringify(next);
        if (next?.spelling && !prefs.spelling) toasted.delete('spelling');
        if (next?.grammar && !prefs.grammar) toasted.delete('grammar');
        prefs = next;
        if (changed) refresh();
      },
      reset: refresh,
      result(message) {
        if (message.id === suggestionsId && selected && 'suggestions' in message) { renderMenu(message.suggestions); return; }
        if (message.id !== id || draft !== input.value || chat() !== owner) return;
        if (message.spelling) spelling = message.spelling;
        if (message.grammar) grammar = message.grammar;
        if (message.completions) { options = message.completions; target = message.target; }
        for (const [key, field] of [['spelling', 'spellingError'], ['grammar', 'grammarError']]) {
          if (!(field in message)) continue;
          if (!message[field]) toasted.delete(key);
          else if (!toasted.has(key)) { toasted.add(key); toast(message[field]); }
        }
        paint();
      },
    };
  };
})();
