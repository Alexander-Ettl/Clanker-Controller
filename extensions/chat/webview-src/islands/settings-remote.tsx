// Reactive Preact + @preact/signals island for Settings > Remote > Mobile Continuity Gateway (UI-01).
// Preserves all data-role selectors, ARIA radiogroup/status semantics, safe SVG parsing, and message contracts.

import { render } from 'preact';
import { signal } from '@preact/signals';

export type RemoteGatewayScope = 'loopback' | 'tailscale' | 'lan';

export interface RemoteGatewayTargetInfo {
  available?: boolean;
  host?: string;
  interfaceName?: string;
}

export interface RemoteGatewayStatus {
  running: boolean;
  scope?: RemoteGatewayScope;
  url?: string | null;
  pairUrl?: string | null;
  qrSvg?: string | null;
  activeSessions?: number;
  expiresAt?: number | null;
}

export interface RemoteGatewayPayload {
  status?: RemoteGatewayStatus;
  targets?: Partial<Record<RemoteGatewayScope, RemoteGatewayTargetInfo>> | null;
  error?: string;
  notice?: string;
}

export interface SettingsRemoteCallbacks {
  postMessage: (msg: Record<string, unknown>) => void;
}

const SCOPES: ReadonlyArray<readonly [RemoteGatewayScope, string]> = [
  ['loopback', 'Loopback'],
  ['tailscale', 'Tailscale'],
  ['lan', 'LAN'],
];

const DEFAULT_STATUS: RemoteGatewayStatus = {
  running: false,
  scope: 'loopback',
  pairUrl: null,
  qrSvg: null,
  activeSessions: 0,
  expiresAt: null,
  url: null,
};

const statusSignal = signal<RemoteGatewayStatus>({ ...DEFAULT_STATUS });
const targetsSignal = signal<Partial<Record<RemoteGatewayScope, RemoteGatewayTargetInfo>> | null>(null);
const selectedScopeSignal = signal<RemoteGatewayScope>('loopback');
const feedbackSignal = signal<{ text: string; tone: '' | 'ok' | 'error' }>({ text: '', tone: '' });
const callbacksSignal = signal<SettingsRemoteCallbacks | null>(null);

function scopeLabel(scope: RemoteGatewayScope): string {
  return scope === 'tailscale' ? 'Tailscale' : scope === 'lan' ? 'LAN' : 'Loopback';
}

function QrSvgBox({ qrSvg }: { qrSvg: string | null | undefined }) {
  return (
    <div
      class="cs-rg-qr-box"
      data-role="rgQrBox"
      aria-label="Mobile pairing QR code"
      ref={(el) => {
        if (!el) return;
        const prev = el.dataset.qrSvg || '';
        const next = qrSvg || '';
        if (prev === next) return;
        el.dataset.qrSvg = next;
        el.replaceChildren();
        if (!next || typeof DOMParser !== 'function') return;
        try {
          const doc = new DOMParser().parseFromString(next, 'image/svg+xml');
          const svg = doc.documentElement;
          if (svg && svg.nodeName.toLowerCase() === 'svg') {
            el.append(document.importNode(svg, true));
          }
        } catch {
          /* ignore malformed SVG */
        }
      }}
    />
  );
}

function RemoteGatewayCard() {
  const st = statusSignal.value;
  const targets = targetsSignal.value;
  const feedback = feedbackSignal.value;
  const cb = callbacksSignal.value;

  const running = Boolean(st.running);
  const scope: RemoteGatewayScope = running ? (st.scope || 'loopback') : selectedScopeSignal.value;
  const sessions = st.activeSessions || 0;
  const devicesLabel = `${sessions} paired ${sessions === 1 ? 'device' : 'devices'}`;
  const remMin = st.expiresAt ? Math.max(1, Math.ceil((st.expiresAt - Date.now()) / 60000)) : 0;

  const statusClasses = [
    'cs-status',
    'cs-status-flush',
    feedback.tone === 'ok' ? 'is-ok' : '',
    feedback.tone === 'error' ? 'is-error' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <div class="cs-grp-head">
        <span class="cs-grp-title">Mobile Continuity</span>
      </div>
      <section class="cs-card" data-role="remoteGatewayCard" data-island="settings-remote">
        <div class="cs-row">
          <div class="cs-info">
            <span class="cs-title">Local web companion</span>
            <span class="cs-desc" data-role="rgDesc">
              {running && st.url
                ? `Listening on ${st.url} · ${devicesLabel}. Private projects stay hidden.`
                : 'Opt-in authenticated web UI for iPhone & tablet. Off by default; private projects stay hidden.'}
            </span>
          </div>
          <span class={`cs-tag${running ? ' is-ok' : ''}`} data-role="rgTag">
            {running ? scopeLabel(scope) : 'Off'}
          </span>
        </div>
        <div class="cs-row cs-row-wrap">
          <div class="cs-info">
            <span class="cs-title">Bind interface</span>
            <span class="cs-desc">
              Defaults to loopback only (127.0.0.1). Pick Tailscale or LAN explicitly for phone access.
            </span>
          </div>
          <div class="pill-track" role="radiogroup" aria-label="Gateway bind interface" data-role="rgScope">
            {SCOPES.map(([key, label]) => {
              const active = key === scope;
              const targetInfo = targets?.[key];
              const unavailable = Boolean(targets && key !== 'loopback' && !targetInfo?.available);
              const title = targetInfo?.host
                ? `${key}: ${targetInfo.host}${targetInfo.interfaceName ? ` (${targetInfo.interfaceName})` : ''}`
                : unavailable
                  ? `No ${key} interface detected`
                  : '';
              return (
                <button
                  key={key}
                  class={`mode-pill${active ? ' active' : ''}`}
                  data-rg-scope={key}
                  type="button"
                  role="radio"
                  aria-checked={active ? 'true' : 'false'}
                  disabled={running || unavailable}
                  title={title || undefined}
                  onClick={() => {
                    if (running || unavailable) return;
                    selectedScopeSignal.value = key;
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
        <div class="cs-actions">
          <button
            class={`cs-btn${running ? '' : ' is-primary'}`}
            data-role="rgToggle"
            type="button"
            onClick={() => {
              feedbackSignal.value = { text: '', tone: '' };
              if (running) cb?.postMessage({ type: 'stopRemoteGateway' });
              else cb?.postMessage({ type: 'startRemoteGateway', scope: selectedScopeSignal.value });
            }}
          >
            {running ? 'Stop gateway' : 'Start gateway'}
          </button>
          <button
            class="cs-btn"
            data-role="rgRotateQr"
            type="button"
            hidden={!running}
            onClick={() => cb?.postMessage({ type: 'rotateRemoteGatewayQr' })}
          >
            New QR code
          </button>
          <button
            class="cs-btn is-danger"
            data-role="rgRevokeAll"
            type="button"
            hidden={!running}
            onClick={() => cb?.postMessage({ type: 'revokeRemoteGatewaySessions' })}
          >
            Revoke all
          </button>
        </div>
        <div class="cs-rg-qr" data-role="rgQrPanel" hidden={!running}>
          <QrSvgBox qrSvg={running ? st.qrSvg : null} />
          <div class="cs-rg-qr-meta">
            <span class="cs-title" data-role="rgUrlTitle">
              Scan with your phone camera
            </span>
            <span class="cs-desc" data-role="rgMetaDesc">
              {st.pairUrl
                ? `Single-use QR link · expires in ~${remMin} min · ${devicesLabel}.`
                : `Pairing code used or expired · ${devicesLabel}. Click "New QR code" to pair another device.`}
            </span>
            <div class="cs-actions cs-rg-qr-actions">
              <button
                class="cs-btn is-small"
                data-role="rgCopyUrl"
                type="button"
                hidden={!st.pairUrl}
                onClick={() => {
                  if (st.pairUrl) cb?.postMessage({ type: 'copyRemoteGatewayUrl', url: st.pairUrl });
                }}
              >
                Copy pairing link
              </button>
            </div>
          </div>
        </div>
        <p class={statusClasses} data-role="rgStatus" role="status" aria-live="polite">
          {feedback.text}
        </p>
      </section>
    </>
  );
}

let remoteHost: HTMLElement | null = null;

export function mountSettingsRemote(container: HTMLElement, callbacks: SettingsRemoteCallbacks): void {
  callbacksSignal.value = callbacks;
  if (remoteHost !== container) {
    container.replaceChildren();
    remoteHost = container;
  }
  render(<RemoteGatewayCard />, container);
}

export function updateSettingsRemote(payload: RemoteGatewayPayload | null | undefined): void {
  if (!payload) return;
  if (payload.targets) {
    targetsSignal.value = payload.targets;
  }
  if (payload.status) {
    statusSignal.value = payload.status;
    if (payload.status.running && payload.status.scope) {
      selectedScopeSignal.value = payload.status.scope;
    }
  }
  if (payload.error) {
    feedbackSignal.value = { text: payload.error, tone: 'error' };
  } else if (payload.notice) {
    feedbackSignal.value = { text: payload.notice, tone: 'ok' };
  }
}
