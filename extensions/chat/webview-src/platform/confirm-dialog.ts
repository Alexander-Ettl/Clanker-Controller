// Native <dialog>.showModal() confirmation controller (UI-01).
// Replaces manual backdrop div, focus-trap arrays, and global Escape keydown plumbing with
// native top-layer modality, ::backdrop blur, and @starting-style transitions.

export interface ConfirmChoice<T = string> {
  label: string;
  value: T;
  primary?: boolean;
  danger?: boolean;
}

export interface ConfirmDialogOptions<T = boolean> {
  title?: string;
  body?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  choices?: readonly ConfirmChoice<T>[] | null;
}

let activeClose: ((result: unknown) => void) | null = null;

export function showConfirmDialog<T = boolean>(
  options: ConfirmDialogOptions<T> = {},
): Promise<T | boolean> {
  activeClose?.(false);
  const {
    title = 'Are you sure?',
    body = '',
    confirmText = 'Confirm',
    cancelText = 'Cancel',
    danger = false,
    choices = null,
  } = options;

  return new Promise((resolve) => {
    const priorFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = document.createElement('dialog');
    dialog.className = 'clanker-confirm-dialog';
    const stamp = Date.now();
    const titleId = `clanker-confirm-title-${stamp}`;
    const bodyId = `clanker-confirm-body-${stamp}`;
    dialog.setAttribute('aria-labelledby', titleId);
    if (body) dialog.setAttribute('aria-describedby', bodyId);

    const heading = document.createElement('h3');
    heading.id = titleId;
    heading.className = 'clanker-confirm-title';
    heading.textContent = title;
    dialog.append(heading);

    if (body) {
      const desc = document.createElement('p');
      desc.id = bodyId;
      desc.className = 'clanker-confirm-body';
      desc.textContent = body;
      dialog.append(desc);
    }

    const actions = document.createElement('div');
    actions.className = 'clanker-confirm-actions';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.className = 'clanker-confirm-btn';
    cancelBtn.dataset.action = 'cancel';
    cancelBtn.textContent = cancelText;
    actions.append(cancelBtn);

    let settled = false;
    const finish = (result: unknown) => {
      if (settled) return;
      settled = true;
      if (activeClose === finish) activeClose = null;
      if (dialog.open) {
        try { dialog.close(); } catch { /* detached */ }
      }
      dialog.remove();
      if (priorFocus && document.contains(priorFocus)) {
        priorFocus.focus({ preventScroll: true });
      }
      resolve(result as T | boolean);
    };

    if (Array.isArray(choices) && choices.length > 0) {
      for (const choice of choices) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `clanker-confirm-btn ${choice.danger ? 'is-danger' : choice.primary ? 'is-primary' : ''}`.trim();
        btn.dataset.action = String(choice.value);
        btn.textContent = choice.label;
        btn.addEventListener('click', () => finish(choice.value));
        actions.append(btn);
      }
    } else {
      const confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = `clanker-confirm-btn ${danger ? 'is-danger' : 'is-primary'}`;
      confirmBtn.dataset.action = 'confirm';
      confirmBtn.textContent = confirmText;
      confirmBtn.addEventListener('click', () => finish(true));
      actions.append(confirmBtn);
    }
    dialog.append(actions);

    cancelBtn.addEventListener('click', () => finish(false));
    dialog.addEventListener('cancel', (event) => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener('pointerdown', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const outside = event.clientX < rect.left || event.clientX > rect.right
        || event.clientY < rect.top || event.clientY > rect.bottom;
      if (outside) finish(false);
    });

    activeClose = finish;
    document.body.append(dialog);
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    cancelBtn.focus({ preventScroll: true });
  });
}
