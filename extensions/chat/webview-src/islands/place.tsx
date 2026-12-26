import { render } from 'preact';

// Where a chat runs. The popover chooses the computer; the strip above the composer appears only when something there
// needs the person: it cannot be reached, it has changes to bring here, or somebody suggested a message.

export interface PlaceChange { path: string; status: string; added?: number; removed?: number }

export interface PlaceInfo {
  nodeId: string;
  label: string;
  state: 'online' | 'connecting' | 'offline';
  problem: string;
  code: boolean;
  running?: boolean;
  result: { commit: string; count: number; files: PlaceChange[]; applied?: boolean } | null;
  /** `same`: the folder had these changes already, so there is nothing to undo. */
  applied: { commit: string; count: number; same?: boolean } | null;
  suggestions: Array<{ id: string; text: string; from?: string }>;
  cloud?: boolean;
  /** What the providers' clouds are doing, in the host's words. */
  notices?: Array<{ provider: string; strong?: string; text: string; working?: boolean; actions: Array<{ action: string; label: string; accent?: boolean }> }>;
}

export interface PlaceNode { id: string; label: string; host: string; state: string; busy: string; problem: string; off?: boolean }

export interface PlacePopoverPayload {
  current: PlaceInfo | null;
  available: boolean;
  error: string;
  busy: boolean;
  nodes: PlaceNode[];
  cloud: PlaceNode;
  /** Chats that only another computer has. */
  elsewhere: PlaceNode[];
}

export interface PlaceCallbacks {
  close?: () => void;
  postMessage: (msg: Record<string, unknown>) => void;
}

export function ComputerIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="1.9" y="2.8" width="12.2" height="8.2" rx="1.6" />
      <path d="M5.8 13.4h4.4M8 11v2.4" />
    </svg>
  );
}

function PlacePopoverView({ payload, cb }: { payload: PlacePopoverPayload; cb: PlaceCallbacks }) {
  const act = (msg: Record<string, unknown>) => () => { cb.close?.(); cb.postMessage(msg); };
  const currentId = payload.current?.nodeId || null;
  const row = (id: string | null, name: string, sub: string, dot: string, off = false) => (
    <div key={id || 'here'} class={`wt-pop-row${id === currentId ? ' is-current' : ''}`}>
      <button
        type="button"
        class="wt-pop-pick"
        data-place={id || 'here'}
        aria-current={id === currentId ? 'true' : undefined}
        disabled={(payload.busy || off) && id !== currentId}
        onClick={id === currentId ? () => cb.close?.() : act({ type: 'setPlace', nodeId: id })}
      >
        <div class="wt-pop-row-main">
          {dot ? <i class={`place-dot is-${dot}`} aria-hidden="true" /> : null}
          <span class="wt-pop-row-name">{name}</span>
          {id === currentId ? <span class="wt-pop-badge is-current">this chat</span> : null}
        </div>
        <div class="wt-pop-row-sub" title={sub}>{sub}</div>
      </button>
    </div>
  );
  return (
    <>
      <div class="wt-pop-head">
        <div class="wt-pop-title"><ComputerIcon /><span>Run this chat on</span></div>
        <div class="wt-pop-head-actions">
          {currentId ? <button type="button" class="wt-pop-btn" onClick={act({ type: 'placeAction', action: 'guests' })}>Guests…</button> : null}
          <button type="button" class="wt-pop-btn" onClick={act({ type: 'placeAction', action: 'settings' })}>
            {payload.nodes.length ? 'Computers…' : 'Add a computer…'}
          </button>
        </div>
      </div>
      <div class="wt-pop-list">
        {row(null, 'This computer', 'Works in your project folder', '')}
        {row(payload.cloud.id, payload.cloud.label, payload.cloud.host, '', payload.cloud.off)}
        {[...payload.nodes, ...payload.elsewhere].map((node) => row(node.id, node.label, node.busy || node.problem || node.host, node.problem ? 'offline' : node.state === 'online' ? 'online' : ''))}
      </div>
      {payload.busy || payload.error || !payload.nodes.length ? (
        <div class="place-pop-note">
          {payload.busy ? 'The chat can move when its turn is finished.'
            : payload.error ? payload.error
              : 'Add a PC or server you reach over SSH. Your turns keep running there when this computer sleeps.'}
        </div>
      ) : null}
    </>
  );
}

export function mountPlacePopover(container: HTMLElement, payload: PlacePopoverPayload, callbacks: PlaceCallbacks): void {
  render(<PlacePopoverView payload={payload} cb={callbacks} />, container);
}

export interface PlaceStripState {
  place: PlaceInfo | null;
  /** What is happening right now, e.g. "Bringing the work from Server here…". */
  busy: string;
  /** The result the person has put away. */
  dismissed: string;
}

const files = (count: number) => (count === 1 ? '1 file' : `${count} files`);

export function stripRows(state: PlaceStripState): number {
  const { place, busy, dismissed } = state;
  if (busy) return 1;
  if (!place) return 0;
  const down = place.state === 'offline' && place.problem ? 1 : 0;
  const result = place.result && !place.running && dismissed !== place.result.commit ? 1 : 0;
  return down + result + (place.notices?.length || 0) + (place.suggestions?.length || 0);
}

function PlaceStripView({ state, cb, onDismiss }: { state: PlaceStripState; cb: PlaceCallbacks; onDismiss: (commit: string) => void }) {
  const { place, busy, dismissed } = state;
  if (busy) return <div class="place-row" role="status"><i class="place-dot is-connecting" aria-hidden="true" /><span class="place-text">{busy}</span></div>;
  if (!place) return null;
  const { result } = place;
  const act = (action: string, provider?: string) => () => cb.postMessage({ type: 'placeAction', action, ...(provider ? { provider } : {}) });
  const there = place.cloud ? 'the cloud' : place.label;
  const added = result?.files.reduce((sum, file) => sum + (file.added || 0), 0) || 0;
  const removed = result?.files.reduce((sum, file) => sum + (file.removed || 0), 0) || 0;
  return (
    <>
      {place.state === 'offline' && place.problem ? (
        <div class="place-row" data-row="offline" role="status">
          <i class="place-dot is-offline" aria-hidden="true" />
          <span class="place-text"><b>{place.label} cannot be reached.</b> {place.problem}</span>
          <span class="place-actions"><button type="button" class="wt-pop-btn" onClick={act('retry')}>Try again</button></span>
        </div>
      ) : null}
      {(place.notices || []).map((notice) => (
        <div class="place-row" data-row="cloud" data-cloud={notice.provider} key={notice.provider} role="status">
          {notice.working ? <i class="place-dot is-connecting" aria-hidden="true" /> : null}
          <span class="place-text"><b>{notice.strong}</b> {notice.text}</span>
          <span class="place-actions">{notice.actions.map((item) => <button type="button" class={`wt-pop-btn${item.accent ? ' is-accent' : ''}`} onClick={act(item.action, notice.provider)}>{item.label}</button>)}</span>
        </div>
      ))}
      {(place.suggestions || []).map((entry) => (
        <div class="place-row" data-row="suggestion" key={entry.id}>
          <span class="place-text"><b>{entry.from || 'A guest'} suggests:</b> {entry.text}</span>
          <span class="place-actions">
            <button type="button" class="wt-pop-btn" onClick={() => cb.postMessage({ type: 'decideSuggestion', id: entry.id, accept: false })}>Dismiss</button>
            <button type="button" class="wt-pop-btn is-accent" onClick={() => cb.postMessage({ type: 'decideSuggestion', id: entry.id, accept: true })}>Send as mine</button>
          </span>
        </div>
      ))}
      {result && !place.running && dismissed !== result.commit ? (
        <div class="place-row" data-row="result">
          <span class="place-text" title={result.files.slice(0, 20).map((file) => file.path).join('\n')}>
            <b>{result.applied ? `${files(result.count)} from ${there} ${result.count === 1 ? 'is' : 'are'} in your folder.` : `${files(result.count)} changed ${place.cloud ? 'in' : 'on'} ${there}.`}</b>
            {' '}<span class="place-add">+{added}</span> <span class="place-del">−{removed}</span>
          </span>
          <span class="place-actions">
            <button type="button" class="wt-pop-btn" onClick={act('show')}>Show</button>
            {result.applied
              ? (place.applied?.same ? null : <button type="button" class="wt-pop-btn" onClick={act('undo')}>Undo</button>)
              : <button type="button" class="wt-pop-btn is-accent" onClick={act('apply')}>Bring here</button>}
            <button type="button" class="wt-pop-mini" aria-label="Hide" title="Hide" onClick={() => onDismiss(result.commit)}>×</button>
          </span>
        </div>
      ) : null}
    </>
  );
}

export function mountPlaceStrip(container: HTMLElement, state: PlaceStripState, callbacks: PlaceCallbacks, onDismiss: (commit: string) => void): void {
  container.hidden = !stripRows(state);
  render(<PlaceStripView state={state} cb={callbacks} onDismiss={onDismiss} />, container);
}
