
import { render } from 'preact';
import { signal } from '@preact/signals';

export interface DeveloperFlags {
  flagUnrenderedEvents: boolean;
  formattingLog: boolean;
  experimentalFreeformUi: boolean;
}

export interface SettingsFileResultPayload {
  action: string;
  ok: boolean;
  applied?: string[];
  skipped?: string[];
  errors?: string[];
  path?: string;
}

export interface RepairResultPayload {
  action: string;
  ok: boolean;
  fixed?: string[];
  errors?: string[];
  backup?: string;
}

export interface SettingsDeveloperCallbacks {
  postMessage: (msg: Record<string, unknown>) => void;
  onFlagUnrenderedChange?: (enabled: boolean) => void;
  onFreeformUiChange?: (enabled: boolean) => void;
  resetIconHtml: string;
  trashIconHtml?: string;
}

type StatusState = { text: string; tone: '' | 'ok' | 'error' };

const flagsSignal = signal<DeveloperFlags>({ flagUnrenderedEvents: false, formattingLog: false, experimentalFreeformUi: false });
const recBusySignal = signal<boolean>(false);
const recStatusSignal = signal<StatusState>({ text: '', tone: '' });
const fileStatusSignal = signal<StatusState>({ text: '', tone: '' });
const repairBusySignal = signal<boolean>(false);
const repairStatusSignal = signal<StatusState>({ text: '', tone: '' });
const resetConfirmOpenSignal = signal<boolean>(false);
const callbacksSignal = signal<SettingsDeveloperCallbacks | null>(null);
let resetBtnEl: HTMLButtonElement | null = null;

function statusClass(tone: '' | 'ok' | 'error'): string {
  return `cs-status cs-status-flush${tone === 'ok' ? ' is-ok' : tone === 'error' ? ' is-error' : ''}`;
}

function DeveloperPaneView() {
  const flags = flagsSignal.value;
  const recBusy = recBusySignal.value;
  const recStatus = recStatusSignal.value;
  const fileStatus = fileStatusSignal.value;
  const repairBusy = repairBusySignal.value;
  const repairStatus = repairStatusSignal.value;
  const resetConfirmOpen = resetConfirmOpenSignal.value;
  const cb = callbacksSignal.value;

  const closeConfirm = () => {
    resetConfirmOpenSignal.value = false;
    resetBtnEl?.focus({ preventScroll: true });
  };

  return (
    <>
      <div class="cs-pane-head">
        <h3 class="cs-pane-title">Developer</h3>
        <p class="cs-pane-sub">Generative UI experiments, event diagnostics, raw agent logs, and recovery.</p>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head">
          <span class="cs-grp-title">Experimental</span>
        </div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Let AI invent generative UI</span>
              <span class="cs-desc">
                Encourages agents to design and render bespoke inline visuals from scratch inside Clanker’s zero-network sandbox (<code>clanker-widget</code>) instead of sticking to preset JSON blocks. Click <b>Promote</b> on any invention you love to turn it into a permanent Clanker block.
              </span>
            </div>
            <button
              class="cs-switch"
              data-role="experimentalFreeformUi"
              role="switch"
              aria-checked={flags.experimentalFreeformUi ? 'true' : 'false'}
              aria-label="Let AI invent generative UI"
              type="button"
              onClick={() => {
                const enabled = !flagsSignal.value.experimentalFreeformUi;
                flagsSignal.value = { ...flagsSignal.value, experimentalFreeformUi: enabled };
                cb?.onFreeformUiChange?.(enabled);
                cb?.postMessage({ type: 'setExperimentalFreeformUi', enabled });
              }}
            />
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head">
          <span class="cs-grp-title">Diagnostics</span>
        </div>
        <section class="cs-card">
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Flag unrendered provider events</span>
              <span class="cs-desc">
                Mark events, content blocks, or tool shapes a CLI sends that Clanker does not render yet right inside the chat. Unique schemas (keys and types only, never file contents) are always recorded locally in unrendered-events.json.
              </span>
            </div>
            <button
              class="cs-switch"
              data-role="flagUnrenderedEvents"
              role="switch"
              aria-checked={flags.flagUnrenderedEvents ? 'true' : 'false'}
              aria-label="Flag unrendered provider events"
              type="button"
              onClick={() => {
                const enabled = !flagsSignal.value.flagUnrenderedEvents;
                flagsSignal.value = { ...flagsSignal.value, flagUnrenderedEvents: enabled };
                cb?.onFlagUnrenderedChange?.(enabled);
                cb?.postMessage({ type: 'setFlagUnrenderedEvents', enabled });
              }}
            />
          </div>
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Formatting log</span>
              <span class="cs-desc">Save formatter input and output for dictation and Polish on this computer.</span>
            </div>
            <div class="cs-ractions">
              <button
                class="cs-btn is-small"
                data-role="openFormattingLog"
                type="button"
                onClick={() => cb?.postMessage({ type: 'openFormattingLog' })}
              >
                Open log
              </button>
              <button
                class="cs-switch"
                data-role="formattingLog"
                role="switch"
                aria-checked={flags.formattingLog ? 'true' : 'false'}
                aria-label="Record formatting samples"
                type="button"
                onClick={() => {
                  const enabled = !flagsSignal.value.formattingLog;
                  flagsSignal.value = { ...flagsSignal.value, formattingLog: enabled };
                  cb?.postMessage({ type: 'setFormattingLog', enabled });
                }}
              />
            </div>
          </div>
          <div class="cs-row">
            <div class="cs-info">
              <span class="cs-title">Agent terminal</span>
              <span class="cs-desc">Raw session output, for debugging.</span>
            </div>
            <button
              class="cs-btn"
              data-role="openTerminal"
              type="button"
              onClick={() => cb?.postMessage({ type: 'openTerminal' })}
            >
              Open
            </button>
          </div>
        </section>
      </div>
      <div class="cs-grp">
        <div class="cs-grp-head">
          <span class="cs-grp-title">Configuration &amp; Recovery</span>
        </div>
        <section class="cs-card">
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">External CLI sessions</span>
              <span class="cs-desc">
                Scan and import chats started outside Clanker in Claude Code, Codex, Antigravity, GitHub Copilot CLI, or OpenCode. Strictly read-only — continues with native session resume.
              </span>
            </div>
            <button
              class="cs-btn is-small"
              data-role="openExternalSessions"
              type="button"
              onClick={() => cb?.postMessage({ type: 'openExternalSessions' })}
            >
              Scan &amp; import…
            </button>
          </div>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Recommended settings</span>
              <span class="cs-desc">
                Apply recommendations to settings you haven’t set. This can enable editor shortcuts, open Clanker on startup, apply Linux memory limits, update idle CLIs, warm usage windows, set Clean detail level (2), and use Groq for missing chat titles when connected.
              </span>
            </div>
            <button
              class="cs-btn is-small"
              data-role="applyRecommendedSettings"
              type="button"
              disabled={recBusy}
              onClick={() => {
                recBusySignal.value = true;
                recStatusSignal.value = { text: 'Applying recommendations…', tone: '' };
                cb?.postMessage({ type: 'applyRecommendedSettings' });
              }}
            >
              Apply recommendations
            </button>
          </div>
          <p class={statusClass(recStatus.tone)} data-role="recommendedSettingsStatus" role="status" aria-live="polite">
            {recStatus.text}
          </p>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Settings file</span>
              <span class="cs-desc">
                All Clanker settings as one JSON file. Saving it applies the change at once, and agents can edit it to fix a setting for you.
              </span>
            </div>
            <div class="cs-ractions">
              <button
                class="cs-btn is-small"
                data-role="settingsFileExport"
                type="button"
                onClick={() => cb?.postMessage({ type: 'settingsFileExport' })}
              >
                Export
              </button>
              <button
                class="cs-btn is-small"
                data-role="settingsFileEdit"
                type="button"
                onClick={() => cb?.postMessage({ type: 'settingsFileEdit' })}
              >
                Edit
              </button>
              <button
                class="cs-btn is-small"
                data-role="settingsFileImport"
                type="button"
                onClick={() => cb?.postMessage({ type: 'settingsFileImport' })}
              >
                Import
              </button>
            </div>
          </div>
          <p class={statusClass(fileStatus.tone)} data-role="settingsFileStatus" role="status" aria-live="polite">
            {fileStatus.text}
          </p>
          <div class="cs-row cs-row-wrap">
            <div class="cs-info">
              <span class="cs-title">Reset &amp; repair</span>
              <span class="cs-desc">
                Something broken? <b>Repair</b> clears leftovers of a crash, sets damaged files aside and looks up your CLIs again. <b>Reset</b> puts every setting back to its default and saves the old ones first. Neither touches your chats, projects or accounts.
              </span>
            </div>
            <div class="cs-ractions">
              <button
                class="cs-btn is-small"
                data-role="repairClanker"
                type="button"
                disabled={repairBusy}
                onClick={() => {
                  repairBusySignal.value = true;
                  repairStatusSignal.value = { text: '', tone: '' };
                  cb?.postMessage({ type: 'repairClanker' });
                }}
              >
                <span dangerouslySetInnerHTML={{ __html: cb?.resetIconHtml || '' }} />
                <span>{repairBusy ? 'Working…' : 'Repair'}</span>
              </button>
              <button
                ref={(el) => {
                  resetBtnEl = el;
                }}
                class="cs-btn is-small is-danger"
                data-role="resetClanker"
                type="button"
                disabled={repairBusy}
                onClick={() => {
                  if (!resetConfirmOpenSignal.value) {
                    resetConfirmOpenSignal.value = true;
                  }
                }}
              >
                {cb?.trashIconHtml ? <span dangerouslySetInnerHTML={{ __html: cb.trashIconHtml }} /> : null}
                <span>Reset…</span>
              </button>
            </div>
          </div>
          <p class={statusClass(repairStatus.tone)} data-role="repairStatus" role="status" aria-live="polite">
            {repairStatus.text}
          </p>
          {resetConfirmOpen && (
            <div
              class="cs-confirm"
              data-for="reset"
              role="alertdialog"
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.stopPropagation();
                  closeConfirm();
                }
              }}
            >
              <span class="cs-confirm-icon" dangerouslySetInnerHTML={{ __html: cb?.resetIconHtml || '' }} />
              <div class="cs-confirm-text">
                <b>Reset every Clanker setting?</b>
                <span>
                  Models, hotkeys, paths, composer pins and queue height return to their defaults. Chats, projects and accounts stay. The old settings are saved to a file first.
                </span>
              </div>
              <div class="cs-confirm-actions">
                <button
                  ref={(el) => {
                    if (el && document.activeElement !== el) el.focus({ preventScroll: true });
                  }}
                  class="cs-btn is-small"
                  data-act="cancel"
                  type="button"
                  onClick={closeConfirm}
                >
                  Cancel
                </button>
                <button
                  class="cs-btn is-small is-danger"
                  data-act="reset"
                  type="button"
                  onClick={() => {
                    resetConfirmOpenSignal.value = false;
                    repairBusySignal.value = true;
                    repairStatusSignal.value = { text: 'Resetting…', tone: '' };
                    cb?.postMessage({ type: 'resetClanker' });
                  }}
                >
                  Reset
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </>
  );
}

let developerHost: HTMLElement | null = null;

export function mountSettingsDeveloper(container: HTMLElement, callbacks: SettingsDeveloperCallbacks): void {
  callbacksSignal.value = callbacks;
  if (developerHost !== container) {
    container.replaceChildren();
    developerHost = container;
  }
  container.dataset.island = 'settings-developer';
  render(<DeveloperPaneView />, container);
}

export function setDeveloperFlags(next: Partial<DeveloperFlags>): void {
  flagsSignal.value = {
    flagUnrenderedEvents:
      next.flagUnrenderedEvents !== undefined
        ? Boolean(next.flagUnrenderedEvents)
        : flagsSignal.value.flagUnrenderedEvents,
    formattingLog:
      next.formattingLog !== undefined ? Boolean(next.formattingLog) : flagsSignal.value.formattingLog,
    experimentalFreeformUi:
      next.experimentalFreeformUi !== undefined
        ? Boolean(next.experimentalFreeformUi)
        : flagsSignal.value.experimentalFreeformUi,
  };
}

export function setDeveloperSettingsFileResult(payload: SettingsFileResultPayload): void {
  const { action, ok, applied = [], skipped = [], errors = [], path = '' } = payload;
  if (action === 'recommend') {
    recBusySignal.value = false;
    const text = applied.length
      ? `Applied ${applied.length} ${applied.length === 1 ? 'recommendation' : 'recommendations'}.`
      : ok
        ? 'Recommended settings are up to date.'
        : 'Could not apply recommendations.';
    recStatusSignal.value = {
      text: [text, skipped.length ? 'Your configured settings were kept.' : '', ...errors].filter(Boolean).join(' '),
      tone: ok ? 'ok' : 'error',
    };
    return;
  }
  const name = (key: string) => key.replace('aiChatPanel.', '');
  const base = path.split(/[\\/]/).pop() || '';
  const lines: string[] = [];
  if (!ok) {
    lines.push(
      action === 'export' || action === 'edit'
        ? errors[0] || ''
        : `${action === 'import' ? 'Import' : 'The settings file'} changed nothing${errors.length ? ':' : '.'}`,
      ...(action === 'export' || action === 'edit' ? [] : errors.slice(0, 3)),
    );
  } else if (action === 'export') {
    lines.push(`Exported to ${base}.`);
  } else if (action === 'edit') {
    lines.push('Opened. Save the file to apply your changes.');
  } else {
    lines.push(
      applied.length
        ? `${action === 'import' ? 'Imported' : 'Applied from the file'}: ${applied.map(name).join(', ')}.`
        : 'No changes: every value already matches.',
    );
  }
  if (!ok && skipped.length) lines.push(`Held back: ${skipped.map(name).join(', ')}.`);
  if (ok && skipped.length) lines.push(`Held back (use Import to change): ${skipped.map(name).join(', ')}.`);
  if (!ok && errors.length > 3) lines.push(`…and ${errors.length - 3} more.`);
  fileStatusSignal.value = {
    text: lines.filter(Boolean).join(' '),
    tone: !ok ? 'error' : !skipped.length ? 'ok' : '',
  };
}

export function setDeveloperRepairResult(payload: RepairResultPayload): void {
  const { action, ok, fixed = [], errors = [], backup } = payload;
  repairBusySignal.value = false;
  const lines: string[] = [];
  if (action === 'reset') {
    lines.push(
      ok
        ? `Reset: ${fixed[0]}.${backup ? ` Your old settings are saved as ${backup} (Import restores them).` : ''}`
        : `Reset did not finish: ${errors[0] || 'unknown error'}.`,
    );
  } else if (!ok) {
    lines.push(
      `Repair hit a problem: ${errors.join('; ')}.`,
      ...(fixed.length ? [`Fixed so far: ${fixed.join('; ')}.`] : []),
    );
  } else {
    lines.push(
      fixed.length
        ? `Repaired: ${fixed.join('; ')}. CLI paths and models are being looked up again.`
        : 'Nothing was broken. CLI paths and models are being looked up again.',
    );
  }
  repairStatusSignal.value = {
    text: lines.join(' '),
    tone: ok ? 'ok' : 'error',
  };
}
