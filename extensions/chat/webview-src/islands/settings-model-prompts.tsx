// Reactive Preact + @preact/signals island for Settings > Models > Per-Model Prompts (UI-01 Phase 2).
// Preserves native `<details class="cs-prompt-row"><summary>` + `interpolate-size: allow-keywords`
// animation, Settings search DOM selectors, and keyboard accessibility.

import { Fragment, render } from 'preact';
import { signal } from '@preact/signals';

export interface PromptModelRow {
  id: string;
  agent: string;
  model: string;
  label: string;
  effort?: string | null;
}

export interface RetiredPromptItem {
  model: string;
  label: string;
  text: string;
}

export interface SettingsPromptsProps {
  providers: readonly string[];
  providerMeta: Record<string, { name: string; iconHtml: string }>;
  catalog: readonly PromptModelRow[];
  fetched: readonly PromptModelRow[];
  prompts: Record<string, string>;
  modelSettings: Record<string, { permissionMode?: string } | undefined>;
  retired: readonly RetiredPromptItem[];
  maxPromptLength: number;
  icons: {
    sliders: string;
    shield: string;
    check: string;
    reset: string;
    heart: string;
    copy: string;
    trash: string;
  };
  promptFor: (row: PromptModelRow) => string;
  postMessage: (msg: Record<string, unknown>) => void;
}

const propsSignal = signal<SettingsPromptsProps | null>(null);
const draftsSignal = signal<Record<string, string>>({});
const openSignal = signal<Record<string, boolean>>({});
const copiedSignal = signal<Record<string, boolean>>({});

function firstLine(text: string): string {
  return text.split(/\r?\n/).find((line) => line.trim()) || '';
}

function baseModelId(model: string): string {
  return model.replace(/-(low|medium|high|xhigh|max|ultra)$/, '');
}

function PromptRowItem({ row, props }: { row: PromptModelRow; props: SettingsPromptsProps }) {
  const key = row.id;
  const saved = props.promptFor(row) || '';
  const draft = draftsSignal.value[key] ?? saved;
  const isOpen = Boolean(openSignal.value[key]);
  const isDirty = draft.trim() !== saved;

  const variants = props.fetched.filter(
    (entry) => entry.agent === row.agent && baseModelId(entry.model) === baseModelId(row.model),
  );
  const reasoningChoices = (variants.length ? variants : [row]).map((entry) => {
    const level = entry.effort || /-(low|medium|high|xhigh|max|ultra)$/.exec(entry.model)?.[1];
    return [entry.id, level ? level.charAt(0).toUpperCase() + level.slice(1) : 'Default'] as const;
  });
  const permissionMode = props.modelSettings?.[key]?.permissionMode || 'inherit';

  const onToggle = (e: Event) => {
    const det = e.currentTarget as HTMLDetailsElement;
    openSignal.value = { ...openSignal.value, [key]: det.open };
    if (det.open) {
      const area = det.querySelector('textarea');
      if (area instanceof HTMLTextAreaElement) area.focus({ preventScroll: true });
    }
  };

  return (
    <details
      key={key}
      data-model-id={key}
      class={`cs-prompt-row${saved ? ' has-prompt' : ''}`}
      open={isOpen}
      onToggle={onToggle}
    >
      <summary class="cs-prompt-head">
        <span class="cs-model-label">{row.label}</span>
        <span class="cs-prompt-state">{saved ? firstLine(saved) : 'Configure'}</span>
        <svg class="cs-prompt-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="m4.5 6.5 3.5 3.5 3.5-3.5" />
        </svg>
      </summary>
      <div class="cs-prompt-editor">
        <div class="cs-model-controls">
          <label class="cs-model-field">
            <span class="cs-field-caption">
              <span dangerouslySetInnerHTML={{ __html: props.icons.sliders }} />
              Reasoning
            </span>
            <select
              aria-label={`Reasoning for ${row.label}`}
              value={key}
              disabled={reasoningChoices.length < 2}
              onChange={(e) => {
                const nextId = (e.currentTarget as HTMLSelectElement).value;
                const nextOpen = { ...openSignal.value };
                delete nextOpen[key];
                nextOpen[nextId] = true;
                openSignal.value = nextOpen;
                if (draftsSignal.value[key] !== undefined) {
                  const nextDrafts = { ...draftsSignal.value, [nextId]: draftsSignal.value[key]! };
                  delete nextDrafts[key];
                  draftsSignal.value = nextDrafts;
                }
                props.postMessage({ type: 'changeFavoriteModel', id: key, nextId });
              }}
            >
              {reasoningChoices.map(([id, text]) => (
                <option key={id} value={id}>{text}</option>
              ))}
            </select>
          </label>
          <label class="cs-model-field">
            <span class="cs-field-caption">
              <span dangerouslySetInnerHTML={{ __html: props.icons.shield }} />
              Permissions
            </span>
            <select
              aria-label={`Permissions for ${row.label}`}
              value={permissionMode}
              onChange={(e) => {
                const mode = (e.currentTarget as HTMLSelectElement).value;
                props.postMessage({ type: 'setModelSettings', id: key, permissionMode: mode });
              }}
            >
              <option value="inherit">Use default setting</option>
              <option value="ask">Ask</option>
              <option value="auto">Auto</option>
              <option value="fullAccess">Full Access</option>
            </select>
          </label>
        </div>
        <textarea
          class="cs-prompt-text"
          rows={4}
          maxLength={props.maxPromptLength}
          placeholder="e.g. If this is a design change, verify your work by rendering it out yourself before sending."
          aria-label={`Model prompt for ${row.label}`}
          value={draft}
          onInput={(e) => {
            const val = (e.currentTarget as HTMLTextAreaElement).value;
            draftsSignal.value = { ...draftsSignal.value, [key]: val };
          }}
        />
        <div class="cs-prompt-actions">
          <button
            type="button"
            class="cs-btn is-primary"
            disabled={!isDirty}
            onClick={() => {
              const nextDrafts = { ...draftsSignal.value };
              delete nextDrafts[key];
              draftsSignal.value = nextDrafts;
              props.postMessage({ type: 'setModelPrompt', model: key, label: row.label, text: draft });
            }}
          >
            <span dangerouslySetInnerHTML={{ __html: props.icons.check }} />
            <span>Save</span>
          </button>
          <button
            type="button"
            class="cs-btn is-quiet"
            hidden={!saved}
            onClick={() => {
              const nextDrafts = { ...draftsSignal.value };
              delete nextDrafts[key];
              draftsSignal.value = nextDrafts;
              props.postMessage({ type: 'setModelPrompt', model: key, label: row.label, text: '' });
            }}
          >
            <span dangerouslySetInnerHTML={{ __html: props.icons.reset }} />
            <span>Clear prompt</span>
          </button>
          <span class="cs-desc">Applies to this favorite.</span>
        </div>
        <button
          type="button"
          class="cs-btn is-quiet"
          onClick={() => props.postMessage({ type: 'toggleFavoriteModel', id: key })}
        >
          <span dangerouslySetInnerHTML={{ __html: props.icons.heart }} />
          <span>Remove favorite</span>
        </button>
      </div>
    </details>
  );
}

function PromptListView() {
  const props = propsSignal.value;
  if (!props) return null;
  const rows = props.catalog;
  if (!rows.length) {
    return <p class="cs-note">Favorite a model in Available Models to configure it here.</p>;
  }
  return (
    <>
      {props.providers.map((agent) => {
        const list = rows.filter((row) => row.agent === agent);
        if (!list.length) return null;
        const meta = props.providerMeta[agent] || { name: agent, iconHtml: '' };
        return (
          <Fragment key={agent}>
            <div class="cs-model-head" data-agent={agent}>
              <span class="cs-head-icon" dangerouslySetInnerHTML={{ __html: meta.iconHtml }} />
              <span class="cs-head-name">{meta.name}</span>
              <span class="cs-head-count">{list.length}</span>
            </div>
            {list.map((row) => (
              <PromptRowItem key={row.id} row={row} props={props} />
            ))}
          </Fragment>
        );
      })}
    </>
  );
}

function RetiredPromptsView() {
  const props = propsSignal.value;
  if (!props || !props.retired.length) return null;
  return (
    <>
      {props.retired.map(({ model, label, text }) => {
        const copied = Boolean(copiedSignal.value[model]);
        const doCopy = () => {
          const mark = () => {
            copiedSignal.value = { ...copiedSignal.value, [model]: true };
            setTimeout(() => {
              copiedSignal.value = { ...copiedSignal.value, [model]: false };
            }, 1400);
          };
          if (navigator.clipboard?.writeText) {
            navigator.clipboard.writeText(text).then(mark, () => {});
          } else {
            const scratch = document.createElement('textarea');
            scratch.value = text;
            document.body.append(scratch);
            scratch.select();
            document.execCommand('copy');
            scratch.remove();
            mark();
          }
        };
        return (
          <div key={model} class="cs-prompt-row is-retired">
            <div class="cs-retired-top">
              <span class="cs-model-label" title={model}>{label}</span>
              <button type="button" class="cs-btn" onClick={doCopy}>
                <span dangerouslySetInnerHTML={{ __html: copied ? props.icons.check : props.icons.copy }} />
                <span>{copied ? 'Copied' : 'Copy'}</span>
              </button>
              <button
                type="button"
                class="cs-btn is-quiet"
                onClick={() => props.postMessage({ type: 'setModelPrompt', model, label, text: '' })}
              >
                <span dangerouslySetInnerHTML={{ __html: props.icons.trash }} />
                <span>Delete</span>
              </button>
            </div>
            <p class="cs-retired-text">{text}</p>
          </div>
        );
      })}
    </>
  );
}

let promptListHost: HTMLElement | null = null;
let retiredListHost: HTMLElement | null = null;

export function mountSettingsModelPrompts(
  promptListEl: HTMLElement,
  retiredListEl: HTMLElement | null,
  props: SettingsPromptsProps,
): void {
  propsSignal.value = props;
  if (promptListHost !== promptListEl) {
    promptListEl.replaceChildren();
    promptListHost = promptListEl;
  }
  render(<PromptListView />, promptListEl);
  if (retiredListEl) {
    if (retiredListHost !== retiredListEl) {
      retiredListEl.replaceChildren();
      retiredListHost = retiredListEl;
    }
    render(<RetiredPromptsView />, retiredListEl);
  }
}
