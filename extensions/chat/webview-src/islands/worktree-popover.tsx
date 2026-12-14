// Reactive Preact + @preact/signals island for the Git Worktree Popover (UI-01 Phase 2).
// Renders inside the host's native `popover="auto"` + CSS Anchor Positioned `#worktreePopover`
// container so top-layer modality, light-dismiss, and Liquid Glass styling stay 100% CSS-native.

import { render } from 'preact';
import { computed, signal } from '@preact/signals';

export interface LinkedChatRef {
  id?: string;
  title: string;
}

export interface WorktreeItem {
  branch: string;
  path: string;
  isMain?: boolean;
  isCurrent?: boolean;
  managed?: boolean;
  missing?: boolean;
  dirty?: number;
  ahead?: number;
  linkedChats?: LinkedChatRef[];
}

export interface WorktreePopoverPayload {
  repoRoot?: string;
  canCreate?: boolean;
  current?: WorktreeItem | null;
  worktrees?: WorktreeItem[];
}

export interface WorktreePopoverCallbacks {
  close: () => void;
  postMessage: (msg: Record<string, unknown>) => void;
  openTree: () => void;
}

const payloadSignal = signal<WorktreePopoverPayload | null>(null);
const filterSignal = signal<string>('');
const callbacksSignal = signal<WorktreePopoverCallbacks | null>(null);

const filteredWorktrees = computed(() => {
  const payload = payloadSignal.value;
  const all = Array.isArray(payload?.worktrees) ? payload.worktrees : [];
  const q = filterSignal.value.trim().toLowerCase();
  if (!q) return all;
  return all.filter((wt) => {
    const branch = String(wt.branch || '').toLowerCase();
    const wtPath = String(wt.path || '').toLowerCase();
    const chatTitle = String(wt.linkedChats?.[0]?.title || '').toLowerCase();
    return branch.includes(q) || wtPath.includes(q) || chatTitle.includes(q);
  });
});

function BranchIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.6" />
      <circle cx="4.5" cy="12.5" r="1.6" />
      <circle cx="11.5" cy="6" r="1.6" />
      <path d="M4.5 5.1v5.8M11.5 7.6c0 2.6-3 2.2-7 3.6" />
    </svg>
  );
}

function WorktreePopoverView() {
  const payload = payloadSignal.value;
  const cb = callbacksSignal.value;
  if (!payload || !cb) return null;

  const current = payload.current || null;
  const allWorktrees = Array.isArray(payload.worktrees) ? payload.worktrees : [];
  const visible = filteredWorktrees.value;
  const showFilter = allWorktrees.length >= 5;

  const act = (fn: () => void) => () => {
    cb.close();
    fn();
  };

  return (
    <>
      <div class="wt-pop-head">
        <div class="wt-pop-title">
          <BranchIcon />
          <span title={current ? `${current.branch}\n${current.path}` : (payload.repoRoot || 'Git worktrees')}>
            {current ? current.branch.replace(/^clanker\//, '') : 'Git worktrees'}
          </span>
          {current && current.managed === false ? (
            <span class="wt-pop-badge is-external">external</span>
          ) : null}
        </div>
        <div class="wt-pop-head-actions">
          {payload.repoRoot ? (
            <button
              type="button"
              class="wt-pop-btn is-accent"
              title={current ? 'Create another isolated worktree from HEAD' : 'Create isolated worktree for this chat'}
              onClick={act(() => {
                if (payload.canCreate) cb.postMessage({ type: 'worktreeCommand', args: 'new' });
                else cb.postMessage({ type: 'gitTreeAction', action: 'createWorktree', startPoint: 'HEAD' });
              })}
            >
              + New
            </button>
          ) : null}
          <button
            type="button"
            class="wt-pop-btn"
            title="Open Git branches & worktrees modal"
            onClick={act(() => cb.openTree())}
          >
            Tree
          </button>
        </div>
      </div>

      {current ? (
        <div class="wt-pop-current">
          <div class="wt-pop-current-meta" title={current.path}>
            {current.missing
              ? 'Folder missing on disk'
              : `${current.dirty || 0} changed file${current.dirty === 1 ? '' : 's'}${current.ahead ? ` · ${current.ahead} ahead` : ''}`}
          </div>
          <div class="wt-pop-current-actions">
            {!current.missing ? (
              <>
                <button
                  type="button"
                  class="wt-pop-btn"
                  title="Show changed files against worktree start"
                  onClick={act(() => cb.postMessage({ type: 'gitTreeAction', action: 'diffWorktree', worktreePath: current.path }))}
                >
                  Diff
                </button>
                <button
                  type="button"
                  class="wt-pop-btn"
                  title="Open worktree in a new VS Code window"
                  onClick={act(() => cb.postMessage({ type: 'gitTreeAction', action: 'openWorktreeFolder', worktreePath: current.path }))}
                >
                  Folder
                </button>
                <button
                  type="button"
                  class="wt-pop-btn"
                  title="Open terminal in this worktree"
                  onClick={act(() => cb.postMessage({ type: 'gitTreeAction', action: 'openWorktreeTerminal', worktreePath: current.path }))}
                >
                  Terminal
                </button>
              </>
            ) : null}
            {current.managed === false ? (
              <button
                type="button"
                class="wt-pop-btn is-danger"
                title="Detach chat without deleting this external worktree"
                onClick={act(() => cb.postMessage({ type: 'gitTreeAction', action: 'detachWorktree' }))}
              >
                Detach
              </button>
            ) : (
              <button
                type="button"
                class="wt-pop-btn is-danger"
                title="Remove this Clanker-managed worktree"
                onClick={act(() => cb.postMessage({ type: 'gitTreeAction', action: 'removeWorktree', worktreePath: current.path }))}
              >
                Remove
              </button>
            )}
          </div>
        </div>
      ) : null}

      {showFilter ? (
        <div class="wt-pop-filter">
          <input
            type="text"
            class="wt-pop-filter-input"
            placeholder="Filter worktrees…"
            aria-label="Filter worktrees"
            autocomplete="off"
            spellcheck={false}
            value={filterSignal.value}
            onInput={(e) => { filterSignal.value = (e.currentTarget as HTMLInputElement).value; }}
          />
        </div>
      ) : null}

      <div class="wt-pop-list">
        {!visible.length ? (
          <div class="wt-pop-empty">
            {allWorktrees.length
              ? `No worktrees match "${filterSignal.value.trim()}".`
              : (payload.repoRoot
                ? 'Only the main checkout exists. Click + New to create an isolated worktree.'
                : 'Open a Git project to use worktrees.')}
          </div>
        ) : visible.map((wt) => {
          const subParts: string[] = [];
          if (wt.missing) subParts.push('missing');
          else if ((wt.dirty || 0) > 0) subParts.push(`${wt.dirty} changed`);
          else subParts.push('clean');
          if ((wt.ahead || 0) > 0) subParts.push(`${wt.ahead} ahead`);
          if (wt.linkedChats?.[0]?.title) subParts.push(wt.linkedChats[0].title);

          return (
            <div
              key={wt.path}
              class={`wt-pop-row${wt.isCurrent ? ' is-current' : ''}${wt.missing ? ' is-missing' : ''}`}
            >
              <button
                type="button"
                class="wt-pop-pick"
                disabled={Boolean(wt.missing)}
                title={`${wt.branch}\n${wt.path}${wt.isMain ? ' (main checkout)' : wt.managed ? ' (Clanker worktree)' : ' (external worktree)'}`}
                onClick={act(() => {
                  if (!wt.isCurrent) {
                    cb.postMessage({ type: 'gitTreeAction', action: 'openWorktreeChat', worktreePath: wt.path, branch: wt.branch });
                  }
                })}
              >
                <div class="wt-pop-row-main">
                  <span class="wt-pop-row-name">{wt.branch.replace(/^clanker\//, '')}</span>
                  {wt.isMain ? (
                    <span class="wt-pop-badge">main</span>
                  ) : !wt.managed ? (
                    <span class="wt-pop-badge is-external">external</span>
                  ) : null}
                  {wt.isCurrent ? <span class="wt-pop-badge is-current">active</span> : null}
                </div>
                <div class="wt-pop-row-sub">{subParts.join(' · ')}</div>
              </button>

              {!wt.isMain && !wt.missing ? (
                <div class="wt-pop-row-btns">
                  <button
                    type="button"
                    class="wt-pop-mini"
                    title={`Diff changes in ${wt.branch}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      cb.close();
                      cb.postMessage({ type: 'gitTreeAction', action: 'diffWorktree', worktreePath: wt.path });
                    }}
                  >
                    Diff
                  </button>
                  {wt.managed && !wt.isCurrent ? (
                    <button
                      type="button"
                      class="wt-pop-mini is-danger"
                      title={`Remove worktree ${wt.branch}`}
                      aria-label={`Remove worktree ${wt.branch}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        cb.close();
                        cb.postMessage({ type: 'gitTreeAction', action: 'removeWorktree', worktreePath: wt.path });
                      }}
                    >
                      ×
                    </button>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </>
  );
}

let mountedContainer: HTMLElement | null = null;

export function mountWorktreePopover(
  container: HTMLElement,
  payload: WorktreePopoverPayload,
  callbacks: WorktreePopoverCallbacks,
): void {
  filterSignal.value = '';
  payloadSignal.value = payload;
  callbacksSignal.value = callbacks;
  if (mountedContainer !== container) {
    container.replaceChildren();
    mountedContainer = container;
  }
  render(<WorktreePopoverView />, container);
}

export function unmountWorktreePopover(): void {
  if (mountedContainer) {
    render(null, mountedContainer);
    mountedContainer = null;
  }
  payloadSignal.value = null;
  filterSignal.value = '';
}
