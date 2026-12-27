import { h, render } from 'preact';

// Where a chat runs (chosen in scripts/place-menu.ts). The strip above the composer appears only when something there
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

export interface PlaceCallbacks {
  postMessage: (msg: Record<string, unknown>) => void;
}

export interface PlaceStripState {
  place: PlaceInfo | null;
  /** What is happening right now, e.g. "Bringing the work from Server here…". */
  busy: string;
  /** The result the person has put away. */
  dismissed: string;
}

/** The app's one sign for something at work (scripts/dot-matrix.ts). */
const Working = () => h('dot-matrix', { activity: 'bridge' });
/** A symbol of scripts/place-menu.ts. */
const PlaceMark = ({ icon }: { icon: string }) => <span class="place-mark" data-icon={icon} dangerouslySetInnerHTML={{ __html: (window as any).ClankerPlaces.icon(icon) }} />;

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
  if (busy) return <div class="place-row" role="status"><Working /><span class="place-text">{busy}</span></div>;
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
          <PlaceMark icon="warn" />
          <span class="place-text"><b>{place.label} cannot be reached.</b> {place.problem}</span>
          <span class="place-actions"><button type="button" class="wt-pop-btn" onClick={act('retry')}>Try again</button></span>
        </div>
      ) : null}
      {(place.notices || []).map((notice) => (
        <div class="place-row" data-row="cloud" data-cloud={notice.provider} key={notice.provider} role="status">
          {notice.working ? <Working /> : null}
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
