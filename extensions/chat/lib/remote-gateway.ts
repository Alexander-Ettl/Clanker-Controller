'use strict';

const http = require('node:http') as typeof import('node:http');
const os = require('node:os') as typeof import('node:os');
const crypto = require('node:crypto') as typeof import('node:crypto');

import type { IncomingMessage, OutgoingHttpHeaders, Server, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import type { NetworkInterfaceInfo } from 'node:os';

const { renderQrSvg } = require('./qr-svg.ts') as {
  renderQrSvg: (text: string, opts?: { ecc?: string; size?: number }) => string;
};

type BindScope = 'loopback' | 'tailscale' | 'lan';

interface BindCandidate {
  address: string;
  interfaceName: string;
}

interface InternalBindCandidate extends BindCandidate {
  priority: number;
}

interface LoopbackBindTarget {
  scope: 'loopback';
  host: string;
  interfaceName: string;
  available: true;
}

interface NetworkBindTarget {
  scope: 'tailscale' | 'lan';
  host: string | null;
  interfaceName: string | null;
  available: boolean;
  candidates: BindCandidate[];
}

interface BindTargets {
  loopback: LoopbackBindTarget;
  tailscale: NetworkBindTarget;
  lan: NetworkBindTarget;
}

interface ResolvedBindTarget {
  scope: BindScope;
  host: string;
  interfaceName: string | null;
  available: boolean;
  candidates?: BindCandidate[];
}

interface HttpBodyError extends Error {
  statusCode: number;
}

interface GatewayProject {
  id?: string | number;
  name?: string | null;
  root?: string;
  private?: boolean;
  isPrivate?: boolean;
}

interface GatewayMessageInput {
  id?: string | number | null;
  role?: string;
  text?: unknown;
  content?: unknown;
  timestamp?: string | number | null;
  model?: string | null;
}

interface GatewayApprovalInput {
  actionId?: string | number;
  id?: string | number;
  chatId?: string | number;
  tool?: string | null;
  command?: unknown;
  summary?: unknown;
  detail?: unknown;
  createdAt?: string | number | null;
}

interface GatewayQuestionInput {
  id?: string | number;
  prompt?: unknown;
  question?: unknown;
  options?: unknown[];
  createdAt?: string | number | null;
}

interface GatewayChatInput {
  id: string | number;
  title?: unknown;
  model?: string | null;
  status?: string | null;
  running?: boolean;
  waiting?: boolean;
  pendingApprovals?: GatewayApprovalInput[] | number;
  pendingQuestions?: GatewayQuestionInput[] | number;
  updatedAt?: string | number | null;
  projectName?: string | null;
  project?: GatewayProject | null;
  projectId?: string | number | null;
  projectRoot?: string | null;
  preview?: unknown;
  private?: boolean;
  isPrivate?: boolean;
  messages?: GatewayMessageInput[];
}

interface SanitizedApproval {
  actionId: string;
  chatId: string;
  chatTitle?: string;
  tool: string | null;
  command: string | null;
  summary: string | null;
  detail: string | null;
  createdAt: string | number | null;
}

interface SanitizedQuestion {
  id: string;
  prompt: string;
  options: string[];
  createdAt: string | number | null;
}

interface SanitizedMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string | number | null;
  model: string | null;
}

interface ChatSummaryPayload {
  id: string;
  title: string;
  model: string | null;
  status: string;
  running: boolean;
  waiting: boolean;
  pendingApprovals: number;
  pendingQuestions: number;
  updatedAt: string | number | null;
  projectName: string | null;
  preview: string;
}

interface SanitizedChatDetail extends Omit<ChatSummaryPayload, 'pendingApprovals' | 'pendingQuestions'> {
  messages: SanitizedMessage[];
  pendingApprovals: SanitizedApproval[];
  pendingQuestions: SanitizedQuestion[];
}

interface PrivateMatchers {
  privateIds: Set<string>;
  privateRoots: Set<string>;
}

interface SessionMetadata {
  id: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  remoteAddress: string;
  userAgent: string;
}

interface SseClient {
  res: ServerResponse;
  sessionId: string | null;
  kind: 'master' | 'session';
}

interface PairingState {
  code: string | null;
  expiresAt: number | null;
  used: boolean;
}

type AuthResult =
  | { ok: false; status: 429; retryAfterSec: number }
  | { ok: false; status: 401 }
  | { ok: false; status: 403; message: string }
  | { ok: true; kind: 'master' | 'session'; sessionId: string | null; viaCookie: boolean };

interface BroadcastEvent {
  type?: string;
  event?: string;
  chatId?: string | number;
  private?: boolean;
  isPrivate?: boolean;
  projectPrivate?: boolean;
  [key: string]: unknown;
}

interface RemoteGatewayDeps {
  now?: () => number;
  pairingTtlMs?: number;
  sessionTtlMs?: number;
  maxSessions?: number;
  maxSseClients?: number;
  rateLimitWindowMs?: number;
  rateLimitMaxAttempts?: number;
  heartbeatMs?: number;
  maxBodyBytes?: number;
  maxPromptChars?: number;
  maxMessages?: number;
  maxMessageChars?: number;
  qrSize?: number;
  networkInterfaces?: () => Record<string, NetworkInterfaceInfo[] | undefined>;
  listProjects?: () => Promise<GatewayProject[]> | GatewayProject[];
  listChats?: () => Promise<GatewayChatInput[]> | GatewayChatInput[];
  getChat?: (chatId: string) => Promise<GatewayChatInput | null | undefined> | GatewayChatInput | null | undefined;
  sendPrompt?: (input: { chatId: string; text: string; model?: string }) => Promise<unknown> | unknown;
  settleApproval?: (input: { actionId: string; chatId: string; approved: boolean; always: boolean }) => Promise<boolean | { found?: boolean; [key: string]: unknown } | null | undefined> | boolean | { found?: boolean; [key: string]: unknown } | null | undefined;
}

interface RemoteGatewayStatus {
  running: boolean;
  scope: BindScope;
  host: string | null;
  port: number | null;
  url: string | null;
  pairUrl: string | null;
  qrSvg: string | null;
  activeSessions: number;
  expiresAt: number | null;
}

interface RotatedPairing {
  pairUrl: string | null;
  qrSvg: string | null;
  expiresAt: number | null;
}

interface RevokedSessionsResult extends RotatedPairing {
  revokedCount: number;
}

interface RemoteGateway {
  start: (opts?: { scope?: string; port?: number }) => Promise<RemoteGatewayStatus>;
  stop: () => Promise<void>;
  status: () => RemoteGatewayStatus;
  rotatePairingCode: () => RotatedPairing;
  revokeAllSessions: () => RevokedSessionsResult;
  broadcast: (event: BroadcastEvent | null | undefined) => number;
  getMasterToken: () => string;
}

const SESSION_COOKIE_NAME = 'clanker_remote';
const DEFAULT_PAIRING_TTL_MS = 5 * 60 * 1000;
const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_RATE_LIMIT_MAX_ATTEMPTS = 10;
const DEFAULT_HEARTBEAT_MS = 20 * 1000;
const DEFAULT_MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_MAX_PROMPT_CHARS = 16 * 1024;
const DEFAULT_MAX_MESSAGES = 60;
const DEFAULT_MAX_MESSAGE_CHARS = 16 * 1024;
const MAX_RATE_LIMIT_IPS = 4096;
const MAX_SESSIONS = 16;
const MAX_SSE_CLIENTS = 16;

const ALLOWED_SCOPES = new Set<string>(['loopback', 'tailscale', 'lan']);
const TAILSCALE_IFACE_RE = /^(tailscale|ts|utun|wg)/i;
const VIRTUAL_BRIDGE_IFACE_RE = /^(docker|veth|br-|virbr|cni|flannel|podman|kube|vboxnet|vmnet|wsl)/i;
const SAFE_EVENT_TYPE_RE = /^[a-zA-Z0-9_.:-]{1,64}$/;

function parseIpv4(address: unknown): number[] | null {
  if (typeof address !== 'string') return null;
  const parts = address.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isTailscaleCgnat(address: string): boolean {
  const o = parseIpv4(address);
  return Boolean(o && o[0] === 100 && o[1] >= 64 && o[1] <= 127);
}

function isPrivateRfc1918(address: string): boolean {
  const o = parseIpv4(address);
  if (!o) return false;
  if (o[0] === 10) return true;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return true;
  if (o[0] === 192 && o[1] === 168) return true;
  return false;
}

/**
 * Inspects local network interfaces and returns explicit bind targets for
 * `'loopback'`, `'tailscale'` (CGNAT 100.64.0.0/10), and `'lan'` (RFC1918).
 * Never proposes `0.0.0.0`.
 */
function detectBindTargets(interfacesOverride?: Record<string, NetworkInterfaceInfo[] | undefined>): BindTargets {
  const interfaces = interfacesOverride || os.networkInterfaces();
  const tailscaleCandidates: InternalBindCandidate[] = [];
  const lanCandidates: InternalBindCandidate[] = [];

  for (const [name, list] of Object.entries(interfaces || {})) {
    if (!Array.isArray(list)) continue;
    for (const info of list) {
      if (!info || info.internal) continue;
      const rawFamily: unknown = info.family;
      const family: string | number = typeof rawFamily === 'number' ? rawFamily : String(rawFamily || '');
      if (family !== 'IPv4' && family !== 4) continue;
      const addr = String(info.address || '').trim();
      if (!addr || addr === '0.0.0.0') continue;

      if (isTailscaleCgnat(addr)) {
        tailscaleCandidates.push({
          address: addr,
          interfaceName: name,
          priority: TAILSCALE_IFACE_RE.test(name) ? 0 : 1,
        });
      } else if (isPrivateRfc1918(addr)) {
        lanCandidates.push({
          address: addr,
          interfaceName: name,
          priority: VIRTUAL_BRIDGE_IFACE_RE.test(name) ? 2 : 0,
        });
      }
    }
  }

  tailscaleCandidates.sort((a, b) => a.priority - b.priority || a.interfaceName.localeCompare(b.interfaceName));
  lanCandidates.sort((a, b) => a.priority - b.priority || a.interfaceName.localeCompare(b.interfaceName));

  const tsBest = tailscaleCandidates[0] || null;
  const lanBest = lanCandidates[0] || null;

  return {
    loopback: {
      scope: 'loopback',
      host: '127.0.0.1',
      interfaceName: 'lo',
      available: true,
    },
    tailscale: {
      scope: 'tailscale',
      host: tsBest ? tsBest.address : null,
      interfaceName: tsBest ? tsBest.interfaceName : null,
      available: Boolean(tsBest),
      candidates: tailscaleCandidates.map(({ address, interfaceName }) => ({ address, interfaceName })),
    },
    lan: {
      scope: 'lan',
      host: lanBest ? lanBest.address : null,
      interfaceName: lanBest ? lanBest.interfaceName : null,
      available: Boolean(lanBest),
      candidates: lanCandidates.map(({ address, interfaceName }) => ({ address, interfaceName })),
    },
  };
}

function resolveBindTarget(
  scope?: string,
  interfacesOverride?: Record<string, NetworkInterfaceInfo[] | undefined>,
): ResolvedBindTarget {
  const normalized = String(scope || 'loopback').trim().toLowerCase();
  if (normalized === '0.0.0.0' || !ALLOWED_SCOPES.has(normalized)) {
    throw new Error(
      `Unsupported bind scope "${scope}". Allowed scopes are "loopback", "tailscale", or "lan" (never 0.0.0.0).`
    );
  }
  const targets = detectBindTargets(interfacesOverride);
  const selected = targets[normalized as BindScope];
  if (!selected || !selected.available || !selected.host) {
    if (normalized === 'tailscale') {
      throw new Error('No Tailscale IPv4 interface (100.64.0.0/10) detected on this machine.');
    }
    throw new Error('No private LAN IPv4 interface (RFC1918) detected on this machine.');
  }
  return { ...selected, host: selected.host };
}

function timingSafeEqualStr(a: unknown, b: unknown): boolean {
  if (typeof a !== 'string' || typeof b !== 'string' || !a.length || !b.length) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  const hashA = crypto.createHash('sha256').update(bufA).digest();
  const hashB = crypto.createHash('sha256').update(bufB).digest();
  const equalHashes = crypto.timingSafeEqual(hashA, hashB);
  return equalHashes && bufA.length === bufB.length;
}

function parseCookies(headerValue: string | undefined): Record<string, string> {
  const out: Record<string, string> = Object.create(null);
  if (typeof headerValue !== 'string' || !headerValue) return out;
  for (const part of headerValue.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function parseBearerToken(authHeader: string | undefined): string | null {
  if (typeof authHeader !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
  return match ? match[1] : null;
}

function normalizeRoot(rootPath: unknown): string {
  return typeof rootPath === 'string' ? rootPath.trim().replace(/[\\/]+$/, '').toLowerCase() : '';
}

function clipText(value: unknown, limit: number): string {
  return String(value ?? '').slice(0, limit).replace(/[\uD800-\uDBFF]$/, '');
}

function applySecurityHeaders(res: ServerResponse, { isHtml = false, cspNonce = '' }: { isHtml?: boolean; cspNonce?: string } = {}): void {
  const csp = isHtml
    ? `default-src 'none'; script-src 'nonce-${cspNonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`
    : `default-src 'none'; frame-ancestors 'none'`;
  res.setHeader('Content-Security-Policy', csp);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown, extraHeaders: OutgoingHttpHeaders = {}): void {
  applySecurityHeaders(res);
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req: IncomingMessage, maxBytes: number = DEFAULT_MAX_BODY_BYTES): Promise<Record<string, unknown>> {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    const fail = (statusCode: number, message: string): void => {
      if (settled) return;
      settled = true;
      const err = new Error(message) as HttpBodyError;
      err.statusCode = statusCode;
      reject(err);
    };

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        req.resume();
        fail(413, 'Request body too large.');
        return;
      }
      chunks.push(chunk);
    });
    req.on('error', () => fail(400, 'Failed to read request body.'));
    req.on('end', () => {
      if (settled) return;
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        settled = true;
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          fail(400, 'JSON object body expected.');
          return;
        }
        settled = true;
        resolve(parsed as Record<string, unknown>);
      } catch {
        fail(400, 'Invalid JSON body.');
      }
    });
  });
}

function renderContinuityHtml(cspNonce: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="apple-mobile-web-app-capable" content="yes">
  <meta name="apple-mobile-web-app-status-bar-style" content="default">
  <title>Clanker Continuity</title>
  <style>
    :root {
      color-scheme: light dark;
      --paper: #f7f6f2;
      --surface: #ffffff;
      --surface-subtle: #efede7;
      --ink: #161614;
      --ink-muted: #66635b;
      --hairline: rgba(22, 22, 20, 0.11);
      --accent: #1d4ed8;
      --accent-soft: rgba(29, 78, 216, 0.1);
      --ok: #15803d;
      --ok-soft: rgba(21, 128, 61, 0.12);
      --warn: #b45309;
      --warn-soft: rgba(180, 83, 9, 0.12);
      --danger: #b91c1c;
      --danger-soft: rgba(185, 28, 28, 0.11);
      --shadow: 0 1px 2px rgba(22, 22, 20, 0.06);
      --radius: 14px;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --paper: #111110;
        --surface: #1b1b19;
        --surface-subtle: #242421;
        --ink: #f3f1eb;
        --ink-muted: #9c988e;
        --hairline: rgba(243, 241, 235, 0.12);
        --accent: #60a5fa;
        --accent-soft: rgba(96, 165, 250, 0.16);
        --ok: #4ade80;
        --ok-soft: rgba(74, 222, 128, 0.14);
        --warn: #fbbf24;
        --warn-soft: rgba(251, 191, 36, 0.16);
        --danger: #f87171;
        --danger-soft: rgba(248, 113, 113, 0.15);
        --shadow: 0 1px 2px rgba(0, 0, 0, 0.35);
      }
    }
    * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
    html, body {
      margin: 0;
      padding: 0;
      background: var(--paper);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", system-ui, sans-serif;
      font-size: 15px;
      line-height: 1.45;
      -webkit-font-smoothing: antialiased;
      height: 100%;
    }
    .app {
      max-width: 560px;
      margin: 0 auto;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      background: var(--paper);
    }
    header.topbar {
      position: sticky;
      top: 0;
      z-index: 20;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: max(12px, env(safe-area-inset-top)) 14px 10px;
      background: color-mix(in srgb, var(--paper) 88%, transparent);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border-bottom: 1px solid var(--hairline);
    }
    .title-wrap {
      flex: 1;
      min-width: 0;
    }
    .title {
      font-size: 16px;
      font-weight: 650;
      letter-spacing: -0.015em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .subtitle {
      font-size: 12px;
      color: var(--ink-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      font-weight: 550;
      padding: 4px 9px;
      border-radius: 999px;
      background: var(--surface-subtle);
      color: var(--ink-muted);
      border: 1px solid var(--hairline);
    }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: var(--ink-muted);
    }
    .dot.live { background: var(--ok); }
    .dot.warn { background: var(--warn); }
    .btn {
      appearance: none;
      border: 1px solid var(--hairline);
      background: var(--surface);
      color: var(--ink);
      font: inherit;
      font-size: 13px;
      font-weight: 600;
      padding: 8px 12px;
      min-height: 38px;
      border-radius: 10px;
      cursor: pointer;
    }
    .btn:active { opacity: 0.78; transform: scale(0.99); }
    .btn-ghost { background: transparent; border-color: transparent; padding: 6px 8px; }
    .btn-approve { background: var(--ok); color: #ffffff; border-color: transparent; flex: 1; min-height: 44px; }
    .btn-always { background: var(--accent-soft); color: var(--accent); border-color: transparent; min-height: 44px; }
    .btn-deny { background: var(--danger-soft); color: var(--danger); border-color: transparent; flex: 1; min-height: 44px; }
    .approval-banner {
      margin: 10px 14px 4px;
      padding: 12px 13px;
      border-radius: var(--radius);
      background: var(--surface);
      border: 1px solid var(--warn);
      box-shadow: var(--shadow);
    }
    .approval-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 6px;
    }
    .approval-tag {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--warn);
      background: var(--warn-soft);
      padding: 3px 7px;
      border-radius: 6px;
    }
    .approval-summary {
      font-family: ui-monospace, "SF Mono", Menlo, monospace;
      font-size: 12.5px;
      background: var(--surface-subtle);
      padding: 8px 10px;
      border-radius: 9px;
      margin: 6px 0 10px;
      word-break: break-word;
      white-space: pre-wrap;
    }
    .approval-actions {
      display: flex;
      gap: 8px;
    }
    main {
      flex: 1;
      padding: 10px 14px 20px;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .chat-card {
      width: 100%;
      text-align: left;
      background: var(--surface);
      border: 1px solid var(--hairline);
      border-radius: var(--radius);
      padding: 12px 14px;
      box-shadow: var(--shadow);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 6px;
      color: inherit;
      font: inherit;
    }
    .chat-card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .chat-title {
      font-weight: 620;
      font-size: 15px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .chat-meta {
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--ink-muted);
      flex-wrap: wrap;
    }
    .badge {
      font-size: 11px;
      font-weight: 650;
      padding: 2px 7px;
      border-radius: 999px;
      background: var(--surface-subtle);
      color: var(--ink-muted);
    }
    .badge.running { background: var(--ok-soft); color: var(--ok); }
    .badge.waiting { background: var(--warn-soft); color: var(--warn); }
    .chat-preview {
      font-size: 13px;
      color: var(--ink-muted);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
    }
    .transcript {
      display: flex;
      flex-direction: column;
      gap: 10px;
      padding-bottom: 12px;
    }
    .msg {
      padding: 11px 13px;
      border-radius: var(--radius);
      border: 1px solid var(--hairline);
      background: var(--surface);
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 14.5px;
    }
    .msg.user {
      background: var(--surface-subtle);
      margin-left: 24px;
    }
    .msg.assistant {
      margin-right: 12px;
    }
    .msg-role {
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: var(--ink-muted);
      margin-bottom: 4px;
    }
    .composer-dock {
      position: sticky;
      bottom: 0;
      z-index: 20;
      padding: 10px 14px max(12px, env(safe-area-inset-bottom));
      background: color-mix(in srgb, var(--paper) 92%, transparent);
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      border-top: 1px solid var(--hairline);
    }
    .composer-row {
      display: flex;
      align-items: flex-end;
      gap: 8px;
      background: var(--surface);
      border: 1px solid var(--hairline);
      border-radius: 16px;
      padding: 6px 8px 6px 12px;
      box-shadow: var(--shadow);
    }
    .composer-input {
      flex: 1;
      border: 0;
      background: transparent;
      color: var(--ink);
      font: inherit;
      font-size: 15px;
      line-height: 1.35;
      resize: none;
      max-height: 120px;
      padding: 6px 0;
      outline: none;
    }
    .send-btn {
      border: 0;
      background: var(--ink);
      color: var(--paper);
      font-weight: 650;
      font-size: 14px;
      border-radius: 12px;
      padding: 9px 14px;
      min-height: 38px;
      cursor: pointer;
    }
    .send-btn:disabled { opacity: 0.4; cursor: default; }
    .empty-state, .pair-card {
      margin: 24px 0;
      padding: 20px 16px;
      border-radius: var(--radius);
      background: var(--surface);
      border: 1px solid var(--hairline);
      text-align: center;
    }
    .pair-form {
      display: flex;
      gap: 8px;
      margin-top: 14px;
    }
    .pair-input {
      flex: 1;
      border: 1px solid var(--hairline);
      background: var(--paper);
      color: var(--ink);
      border-radius: 10px;
      padding: 10px 12px;
      font: inherit;
    }
    .toast {
      position: fixed;
      left: 50%;
      bottom: calc(76px + env(safe-area-inset-bottom));
      transform: translateX(-50%);
      background: var(--ink);
      color: var(--paper);
      padding: 8px 14px;
      border-radius: 999px;
      font-size: 13px;
      font-weight: 550;
      opacity: 0;
      pointer-events: none;
      transition: opacity 0.18s ease;
      z-index: 40;
    }
    .toast.show { opacity: 0.94; }
    .hidden { display: none !important; }
  </style>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <button id="backBtn" class="btn btn-ghost hidden" type="button" aria-label="Back to chats">&larr; Chats</button>
      <div class="title-wrap">
        <div id="headerTitle" class="title">Clanker Continuity</div>
        <div id="headerSub" class="subtitle">Mobile remote</div>
      </div>
      <span id="connPill" class="pill"><span id="connDot" class="dot"></span><span id="connLabel">Idle</span></span>
      <button id="revokeBtn" class="btn btn-ghost hidden" type="button" title="Revoke all sessions">Lock</button>
    </header>

    <section id="approvalBanner" class="approval-banner hidden" aria-live="polite"></section>

    <main id="mainContent"></main>

    <footer id="composerDock" class="composer-dock hidden">
      <form id="composerForm" class="composer-row">
        <textarea id="composerInput" class="composer-input" rows="1" placeholder="Send or queue a prompt…" maxlength="16000"></textarea>
        <button id="sendBtn" class="send-btn" type="submit">Send</button>
      </form>
    </footer>
  </div>
  <div id="toast" class="toast" role="status" aria-live="polite"></div>

  <script nonce="${cspNonce}">
    (function () {
      const state = {
        authenticated: false,
        chats: [],
        activeChatId: null,
        activeChat: null,
        pendingApprovals: [],
        streamBuffer: '',
        eventSource: null,
      };

      const $ = (id) => document.getElementById(id);
      const backBtn = $('backBtn');
      const headerTitle = $('headerTitle');
      const headerSub = $('headerSub');
      const connDot = $('connDot');
      const connLabel = $('connLabel');
      const revokeBtn = $('revokeBtn');
      const approvalBanner = $('approvalBanner');
      const mainContent = $('mainContent');
      const composerDock = $('composerDock');
      const composerForm = $('composerForm');
      const composerInput = $('composerInput');
      const sendBtn = $('sendBtn');
      const toastEl = $('toast');

      let toastTimer = null;
      function showToast(msg) {
        toastEl.textContent = msg;
        toastEl.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
      }

      function setConn(kind, label) {
        connDot.className = 'dot' + (kind ? ' ' + kind : '');
        connLabel.textContent = label;
      }

      async function apiFetch(path, opts) {
        const res = await fetch(path, {
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', ...(opts && opts.headers ? opts.headers : {}) },
          ...opts,
        });
        if (res.status === 401) {
          state.authenticated = false;
          disconnectEvents();
          renderPairScreen();
          throw new Error('Unauthorized');
        }
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('HTTP ' + res.status));
        return data;
      }

      function renderPairScreen() {
        backBtn.classList.add('hidden');
        revokeBtn.classList.add('hidden');
        composerDock.classList.add('hidden');
        approvalBanner.classList.add('hidden');
        headerTitle.textContent = 'Clanker Continuity';
        headerSub.textContent = 'Device pairing required';
        setConn('warn', 'Locked');
        mainContent.textContent = '';

        const card = document.createElement('div');
        card.className = 'pair-card';
        const h = document.createElement('div');
        h.style.fontWeight = '650';
        h.style.fontSize = '16px';
        h.textContent = 'Pair this device';
        const p = document.createElement('p');
        p.style.color = 'var(--ink-muted)';
        p.style.margin = '8px 0 0';
        p.textContent = 'Scan the QR code in Clanker Controller Settings on your desktop, or enter a single-use pairing code below.';
        const form = document.createElement('form');
        form.className = 'pair-form';
        form.method = 'GET';
        form.action = '/pair';
        const input = document.createElement('input');
        input.className = 'pair-input';
        input.name = 'code';
        input.placeholder = 'Pairing code';
        input.autocomplete = 'off';
        input.required = true;
        const btn = document.createElement('button');
        btn.className = 'send-btn';
        btn.type = 'submit';
        btn.textContent = 'Pair';
        form.append(input, btn);
        card.append(h, p, form);
        mainContent.append(card);
      }

      function collectBannerApproval() {
        if (state.activeChat && Array.isArray(state.activeChat.pendingApprovals) && state.activeChat.pendingApprovals.length) {
          return { ...state.activeChat.pendingApprovals[0], chatId: state.activeChat.id, chatTitle: state.activeChat.title };
        }
        if (state.pendingApprovals.length) return state.pendingApprovals[0];
        return null;
      }

      function renderApprovalBanner() {
        const item = collectBannerApproval();
        approvalBanner.textContent = '';
        if (!item) {
          approvalBanner.classList.add('hidden');
          return;
        }
        approvalBanner.classList.remove('hidden');

        const head = document.createElement('div');
        head.className = 'approval-head';
        const tag = document.createElement('span');
        tag.className = 'approval-tag';
        tag.textContent = 'Approval Needed';
        const meta = document.createElement('span');
        meta.className = 'subtitle';
        meta.textContent = item.chatTitle || item.tool || 'Agent action';
        head.append(tag, meta);

        const summary = document.createElement('div');
        summary.className = 'approval-summary';
        summary.textContent = item.summary || item.command || item.detail || item.tool || 'Allow pending tool action?';

        const actions = document.createElement('div');
        actions.className = 'approval-actions';

        const allowBtn = document.createElement('button');
        allowBtn.type = 'button';
        allowBtn.className = 'btn btn-approve';
        allowBtn.textContent = 'Allow';
        allowBtn.onclick = () => settleApproval(item, true, false);

        const alwaysBtn = document.createElement('button');
        alwaysBtn.type = 'button';
        alwaysBtn.className = 'btn btn-always';
        alwaysBtn.textContent = 'Always';
        alwaysBtn.onclick = () => settleApproval(item, true, true);

        const denyBtn = document.createElement('button');
        denyBtn.type = 'button';
        denyBtn.className = 'btn btn-deny';
        denyBtn.textContent = 'Deny';
        denyBtn.onclick = () => settleApproval(item, false, false);

        actions.append(allowBtn, alwaysBtn, denyBtn);
        approvalBanner.append(head, summary, actions);
      }

      async function settleApproval(item, approved, always) {
        const actionId = item.actionId || item.id;
        if (!actionId) return;
        try {
          await apiFetch('/api/approvals/' + encodeURIComponent(actionId), {
            method: 'POST',
            body: JSON.stringify({ chatId: item.chatId || state.activeChatId, approved, always }),
          });
          state.pendingApprovals = state.pendingApprovals.filter((a) => (a.actionId || a.id) !== actionId);
          if (state.activeChat && Array.isArray(state.activeChat.pendingApprovals)) {
            state.activeChat.pendingApprovals = state.activeChat.pendingApprovals.filter((a) => (a.actionId || a.id) !== actionId);
          }
          renderApprovalBanner();
          showToast(approved ? (always ? 'Approved (always)' : 'Approved') : 'Denied');
          await refreshChats();
        } catch (err) {
          showToast(err.message || 'Approval failed');
        }
      }

      function renderChatList() {
        backBtn.classList.add('hidden');
        composerDock.classList.add('hidden');
        revokeBtn.classList.remove('hidden');
        headerTitle.textContent = 'Clanker Continuity';
        headerSub.textContent = state.chats.length + (state.chats.length === 1 ? ' chat' : ' chats');
        renderApprovalBanner();
        mainContent.textContent = '';

        if (!state.chats.length) {
          const empty = document.createElement('div');
          empty.className = 'empty-state';
          empty.textContent = 'No active chats yet. Start one on your desktop and it will appear here live.';
          mainContent.append(empty);
          return;
        }

        for (const chat of state.chats) {
          const card = document.createElement('button');
          card.type = 'button';
          card.className = 'chat-card';
          card.onclick = () => openChat(chat.id);

          const top = document.createElement('div');
          top.className = 'chat-card-top';
          const title = document.createElement('div');
          title.className = 'chat-title';
          title.textContent = chat.title || 'Untitled chat';
          top.append(title);

          if (chat.pendingApprovals > 0) {
            const b = document.createElement('span');
            b.className = 'badge waiting';
            b.textContent = chat.pendingApprovals + ' waiting';
            top.append(b);
          } else if (chat.running) {
            const b = document.createElement('span');
            b.className = 'badge running';
            b.textContent = 'Running';
            top.append(b);
          }

          const meta = document.createElement('div');
          meta.className = 'chat-meta';
          const parts = [chat.projectName, chat.model, chat.status].filter(Boolean);
          meta.textContent = parts.join(' · ');

          card.append(top, meta);
          if (chat.preview) {
            const prev = document.createElement('div');
            prev.className = 'chat-preview';
            prev.textContent = chat.preview;
            card.append(prev);
          }
          mainContent.append(card);
        }
      }

      function renderTranscript() {
        const chat = state.activeChat;
        if (!chat) {
          renderChatList();
          return;
        }
        backBtn.classList.remove('hidden');
        composerDock.classList.remove('hidden');
        revokeBtn.classList.remove('hidden');
        headerTitle.textContent = chat.title || 'Chat';
        headerSub.textContent = [chat.projectName, chat.model, chat.running ? 'Running' : chat.status].filter(Boolean).join(' · ') || 'Connected';
        renderApprovalBanner();

        mainContent.textContent = '';
        const wrap = document.createElement('div');
        wrap.className = 'transcript';

        const msgs = Array.isArray(chat.messages) ? chat.messages : [];
        if (!msgs.length && !state.streamBuffer) {
          const empty = document.createElement('div');
          empty.className = 'empty-state';
          empty.textContent = 'No messages yet. Send a prompt below.';
          wrap.append(empty);
        } else {
          for (const msg of msgs) {
            const box = document.createElement('div');
            box.className = 'msg ' + (msg.role === 'user' ? 'user' : 'assistant');
            const role = document.createElement('div');
            role.className = 'msg-role';
            role.textContent = msg.role === 'user' ? 'You' : (msg.model || chat.model || 'Assistant');
            const body = document.createElement('div');
            body.textContent = msg.text || '';
            box.append(role, body);
            wrap.append(box);
          }
          if (state.streamBuffer) {
            const live = document.createElement('div');
            live.className = 'msg assistant';
            live.id = 'liveDeltaMsg';
            const role = document.createElement('div');
            role.className = 'msg-role';
            role.textContent = (chat.model || 'Assistant') + ' · streaming';
            const body = document.createElement('div');
            body.textContent = state.streamBuffer;
            live.append(role, body);
            wrap.append(live);
          }
        }
        mainContent.append(wrap);
      }

      async function refreshChats() {
        const data = await apiFetch('/api/chats');
        state.authenticated = true;
        state.chats = Array.isArray(data.chats) ? data.chats : [];
        if (Array.isArray(data.pendingApprovals)) {
          state.pendingApprovals = data.pendingApprovals;
        }
        if (!state.activeChatId) {
          renderChatList();
        } else {
          renderApprovalBanner();
        }
      }

      async function openChat(chatId) {
        state.activeChatId = chatId;
        state.streamBuffer = '';
        try {
          const detail = await apiFetch('/api/chats/' + encodeURIComponent(chatId));
          state.activeChat = detail;
          renderTranscript();
          window.scrollTo(0, document.body.scrollHeight);
        } catch (err) {
          showToast(err.message || 'Could not load chat');
        }
      }

      function disconnectEvents() {
        if (state.eventSource) {
          state.eventSource.close();
          state.eventSource = null;
        }
      }

      function connectEvents() {
        disconnectEvents();
        const es = new EventSource('/api/events');
        state.eventSource = es;
        es.onopen = () => setConn('live', 'Live');
        es.onerror = () => setConn('warn', 'Reconnecting');
        es.addEventListener('ping', () => setConn('live', 'Live'));
        es.addEventListener('chat_update', () => {
          refreshChats().catch(() => {});
          if (state.activeChatId) openChat(state.activeChatId);
        });
        es.addEventListener('delta', (ev) => {
          try {
            const payload = JSON.parse(ev.data || '{}');
            if (payload.chatId && payload.chatId === state.activeChatId && typeof payload.text === 'string') {
              state.streamBuffer += payload.text;
              renderTranscript();
            }
          } catch {}
        });
        es.addEventListener('approval_required', (ev) => {
          try {
            const payload = JSON.parse(ev.data || '{}');
            const id = payload.actionId || payload.id;
            if (id && !state.pendingApprovals.some((a) => (a.actionId || a.id) === id)) {
              state.pendingApprovals.unshift(payload);
            }
            if (state.activeChat && payload.chatId === state.activeChat.id) {
              state.activeChat.pendingApprovals = [payload, ...(state.activeChat.pendingApprovals || []).filter((a) => (a.actionId || a.id) !== id)];
            }
            renderApprovalBanner();
          } catch {}
        });
        es.addEventListener('card_settled', (ev) => {
          try {
            const payload = JSON.parse(ev.data || '{}');
            const id = payload.actionId || payload.id;
            state.pendingApprovals = state.pendingApprovals.filter((a) => (a.actionId || a.id) !== id);
            if (state.activeChat && Array.isArray(state.activeChat.pendingApprovals)) {
              state.activeChat.pendingApprovals = state.activeChat.pendingApprovals.filter((a) => (a.actionId || a.id) !== id);
            }
            renderApprovalBanner();
          } catch {}
        });
      }

      backBtn.addEventListener('click', () => {
        state.activeChatId = null;
        state.activeChat = null;
        state.streamBuffer = '';
        renderChatList();
      });

      revokeBtn.addEventListener('click', async () => {
        if (!window.confirm('Revoke all paired mobile sessions and rotate the pairing code?')) return;
        try {
          await apiFetch('/api/revoke-all', { method: 'POST', body: '{}' });
          disconnectEvents();
          renderPairScreen();
          showToast('All sessions revoked');
        } catch (err) {
          showToast(err.message || 'Revoke failed');
        }
      });

      composerForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!state.activeChatId) return;
        const text = composerInput.value.trim();
        if (!text) return;
        sendBtn.disabled = true;
        try {
          await apiFetch('/api/chats/' + encodeURIComponent(state.activeChatId) + '/prompt', {
            method: 'POST',
            body: JSON.stringify({ text }),
          });
          composerInput.value = '';
          if (state.activeChat) {
            state.activeChat.messages = [...(state.activeChat.messages || []), { role: 'user', text, timestamp: Date.now() }];
            renderTranscript();
          }
          showToast('Prompt sent');
        } catch (err) {
          showToast(err.message || 'Send failed');
        } finally {
          sendBtn.disabled = false;
        }
      });

      refreshChats()
        .then(() => connectEvents())
        .catch(() => {});
    })();
  </script>
</body>
</html>`;
}

/**
 * Creates an opt-in authenticated HTTP + SSE continuity gateway.
 */
function createRemoteGateway(deps: RemoteGatewayDeps = {}): RemoteGateway {
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const pairingTtlMs = Number.isFinite(deps.pairingTtlMs) && (deps.pairingTtlMs as number) > 0
    ? (deps.pairingTtlMs as number)
    : DEFAULT_PAIRING_TTL_MS;
  const sessionTtlMs = Number.isFinite(deps.sessionTtlMs) && (deps.sessionTtlMs as number) > 0
    ? (deps.sessionTtlMs as number)
    : DEFAULT_SESSION_TTL_MS;
  const maxSessions = Number.isInteger(deps.maxSessions) && (deps.maxSessions as number) > 0
    ? (deps.maxSessions as number)
    : MAX_SESSIONS;
  const maxSseClients = Number.isInteger(deps.maxSseClients) && (deps.maxSseClients as number) > 0
    ? (deps.maxSseClients as number)
    : MAX_SSE_CLIENTS;
  const rateLimitWindowMs = Number.isFinite(deps.rateLimitWindowMs) && (deps.rateLimitWindowMs as number) > 0
    ? (deps.rateLimitWindowMs as number)
    : DEFAULT_RATE_LIMIT_WINDOW_MS;
  const rateLimitMaxAttempts = Number.isInteger(deps.rateLimitMaxAttempts) && (deps.rateLimitMaxAttempts as number) > 0
    ? (deps.rateLimitMaxAttempts as number)
    : DEFAULT_RATE_LIMIT_MAX_ATTEMPTS;
  const heartbeatMs = Number.isFinite(deps.heartbeatMs) && (deps.heartbeatMs as number) > 0
    ? (deps.heartbeatMs as number)
    : DEFAULT_HEARTBEAT_MS;
  const maxBodyBytes = Number.isInteger(deps.maxBodyBytes) && (deps.maxBodyBytes as number) > 0
    ? (deps.maxBodyBytes as number)
    : DEFAULT_MAX_BODY_BYTES;
  const maxPromptChars = Number.isInteger(deps.maxPromptChars) && (deps.maxPromptChars as number) > 0
    ? (deps.maxPromptChars as number)
    : DEFAULT_MAX_PROMPT_CHARS;
  const maxMessages = Number.isInteger(deps.maxMessages) && (deps.maxMessages as number) > 0
    ? (deps.maxMessages as number)
    : DEFAULT_MAX_MESSAGES;
  const maxMessageChars = Number.isInteger(deps.maxMessageChars) && (deps.maxMessageChars as number) > 0
    ? (deps.maxMessageChars as number)
    : DEFAULT_MAX_MESSAGE_CHARS;
  const qrSize = Number.isFinite(deps.qrSize) && (deps.qrSize as number) > 0 ? (deps.qrSize as number) : 200;

  // Cryptographically random 32-byte master token for programmatic Bearer access.
  const masterToken = crypto.randomBytes(32).toString('base64url');

  // Active paired mobile sessions: token -> metadata
  const sessions = new Map<string, SessionMetadata>();
  // Active SSE response streams: { res, sessionId, kind }
  const sseClients = new Set<SseClient>();
  // Open TCP sockets so stop() closes cleanly even with keep-alive / SSE
  const openSockets = new Set<Socket>();
  // Per-IP auth failure timestamps
  const authFailures = new Map<string, number[]>();
  // Known private chat IDs (refreshed on chat/project lookups)
  const knownPrivateChatIds = new Set<string>();

  let server: Server | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;
  let activeScope: BindScope = 'loopback';
  let activeHost: string | null = null;
  let activePort: number | null = null;

  // Single-use pairing code with 5-minute TTL
  let pairing: PairingState = {
    code: null,
    expiresAt: null,
    used: true,
  };

  function buildBaseUrl(): string | null {
    if (!running || !activeHost || !activePort) return null;
    return `http://${activeHost}:${activePort}`;
  }

  function buildPairUrl(): string | null {
    const base = buildBaseUrl();
    if (!base || !pairing.code || pairing.used || (pairing.expiresAt && now() >= pairing.expiresAt)) {
      return null;
    }
    return `${base}/pair?code=${encodeURIComponent(pairing.code)}`;
  }

  function buildQrSvg(): string | null {
    const pairUrl = buildPairUrl();
    if (!pairUrl) return null;
    return renderQrSvg(pairUrl, { ecc: 'M', size: qrSize });
  }

  function generatePairingCode(): PairingState {
    // 18 bytes = 144 bits of cryptographic entropy -> 24 base64url chars (compact QR Version 4-5)
    const code = crypto.randomBytes(18).toString('base64url');
    pairing = {
      code,
      expiresAt: now() + pairingTtlMs,
      used: false,
    };
    return pairing;
  }

  function clientIp(req: IncomingMessage): string {
    return String(req.socket?.remoteAddress || 'unknown');
  }

  function getRateLimitState(ip: string): { limited: boolean; retryAfterSec: number } {
    const cutoff = now() - rateLimitWindowMs;
    const list = authFailures.get(ip);
    if (!list || !list.length) return { limited: false, retryAfterSec: 0 };
    const recent = list.filter((ts) => ts > cutoff);
    if (recent.length) authFailures.set(ip, recent);
    else authFailures.delete(ip);
    if (recent.length >= rateLimitMaxAttempts) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + rateLimitWindowMs - now()) / 1000));
      return { limited: true, retryAfterSec };
    }
    return { limited: false, retryAfterSec: 0 };
  }

  function recordAuthFailure(ip: string): void {
    const cutoff = now() - rateLimitWindowMs;
    const prev = authFailures.get(ip) || [];
    const recent = prev.filter((ts) => ts > cutoff);
    recent.push(now());
    if (!authFailures.has(ip) && authFailures.size >= MAX_RATE_LIMIT_IPS) {
      const firstKey = authFailures.keys().next().value;
      if (firstKey !== undefined) authFailures.delete(firstKey);
    }
    authFailures.set(ip, recent);
  }

  function pruneExpiredSessions(): void {
    const t = now();
    for (const [token, meta] of sessions.entries()) {
      if (meta.expiresAt && t >= meta.expiresAt) {
        sessions.delete(token);
        for (const client of Array.from(sseClients)) {
          if (client.sessionId === meta.id) {
            sseClients.delete(client);
            try { client.res.end(); } catch {}
          }
        }
      }
    }
  }

  function isAllowedHostHeader(hostHeader: string | undefined): boolean {
    if (!activeHost || !activePort) return true;
    if (typeof hostHeader !== 'string' || !hostHeader.trim()) return false;
    const normalized = hostHeader.trim().toLowerCase();
    const expected = `${activeHost.toLowerCase()}:${activePort}`;
    if (normalized === expected) return true;
    if (activeScope === 'loopback' && (normalized === `localhost:${activePort}` || normalized === `[::1]:${activePort}`)) {
      return true;
    }
    return false;
  }

  function authenticateRequest(req: IncomingMessage): AuthResult {
    pruneExpiredSessions();
    const ip = clientIp(req);
    const rl = getRateLimitState(ip);
    if (rl.limited) {
      return { ok: false, status: 429, retryAfterSec: rl.retryAfterSec };
    }

    const bearer = parseBearerToken(req.headers.authorization);
    const cookies = parseCookies(req.headers.cookie);
    const cookieToken = typeof cookies[SESSION_COOKIE_NAME] === 'string' ? cookies[SESSION_COOKIE_NAME] : null;

    let matched: { kind: 'master' | 'session'; sessionId: string | null; viaCookie: boolean } | null = null;
    if (bearer) {
      if (timingSafeEqualStr(bearer, masterToken)) {
        matched = { kind: 'master', sessionId: null, viaCookie: false };
      } else {
        for (const [token, meta] of sessions.entries()) {
          if (timingSafeEqualStr(bearer, token)) {
            meta.lastSeenAt = now();
            matched = { kind: 'session', sessionId: meta.id, viaCookie: false };
            break;
          }
        }
      }
    }

    if (!matched && cookieToken) {
      for (const [token, meta] of sessions.entries()) {
        if (timingSafeEqualStr(cookieToken, token)) {
          meta.lastSeenAt = now();
          matched = { kind: 'session', sessionId: meta.id, viaCookie: true };
          break;
        }
      }
    }

    if (!matched) {
      recordAuthFailure(ip);
      return { ok: false, status: 401 };
    }

    // Extra CSRF defense for cookie-authenticated state-changing requests
    if (matched.viaCookie && req.method !== 'GET' && req.method !== 'HEAD') {
      const fetchSite = typeof req.headers['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].trim().toLowerCase() : '';
      if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
        return { ok: false, status: 403, message: 'Cross-site request rejected.' };
      }
      if (req.headers.origin) {
        if (req.headers.origin === 'null') {
          return { ok: false, status: 403, message: 'Null Origin rejected.' };
        }
        try {
          const originHost = new URL(req.headers.origin).host;
          if (req.headers.host && originHost !== req.headers.host) {
            return { ok: false, status: 403, message: 'Cross-origin request rejected.' };
          }
        } catch {
          return { ok: false, status: 403, message: 'Invalid Origin header.' };
        }
      }
    }

    return { ok: true, ...matched };
  }

  async function getPrivateMatchers(): Promise<PrivateMatchers> {
    const privateIds = new Set<string>();
    const privateRoots = new Set<string>();
    if (typeof deps.listProjects === 'function') {
      const projects = await deps.listProjects();
      if (Array.isArray(projects)) {
        for (const project of projects) {
          if (project && (project.private || project.isPrivate)) {
            if (project.id) privateIds.add(String(project.id));
            if (project.root) privateRoots.add(normalizeRoot(project.root));
          }
        }
      }
    }
    return { privateIds, privateRoots };
  }

  function isChatPrivate(chat: GatewayChatInput | null | undefined, matchers: PrivateMatchers): boolean {
    if (!chat || typeof chat !== 'object') return false;
    if (chat.private || chat.isPrivate) return true;
    if (chat.project && (chat.project.private || chat.project.isPrivate)) return true;
    if (chat.projectId && matchers.privateIds.has(String(chat.projectId))) return true;
    if (chat.projectRoot && matchers.privateRoots.has(normalizeRoot(chat.projectRoot))) return true;
    return false;
  }

  function summarizeChat(chat: GatewayChatInput): ChatSummaryPayload {
    const pendingApprovals = Array.isArray(chat.pendingApprovals)
      ? chat.pendingApprovals.length
      : Number(chat.pendingApprovals || 0);
    const pendingQuestions = Array.isArray(chat.pendingQuestions)
      ? chat.pendingQuestions.length
      : Number(chat.pendingQuestions || 0);
    const runningChat = Boolean(chat.running || chat.status === 'running');
    const waitingChat = Boolean(chat.waiting || pendingApprovals > 0 || pendingQuestions > 0 || chat.status === 'waiting');
    return {
      id: String(chat.id),
      title: clipText(chat.title || 'Untitled chat', 200),
      model: chat.model ? String(chat.model) : null,
      status: waitingChat ? 'waiting' : (runningChat ? 'running' : String(chat.status || 'idle')),
      running: runningChat,
      waiting: waitingChat,
      pendingApprovals,
      pendingQuestions,
      updatedAt: chat.updatedAt || null,
      projectName: chat.projectName || chat.project?.name || null,
      preview: chat.preview ? clipText(chat.preview, 300) : '',
    };
  }

  async function loadVisibleChats(): Promise<{ visible: GatewayChatInput[]; matchers: PrivateMatchers }> {
    const matchers = await getPrivateMatchers();
    const raw = typeof deps.listChats === 'function' ? await deps.listChats() : [];
    const visible: GatewayChatInput[] = [];
    if (Array.isArray(raw)) {
      for (const chat of raw) {
        if (!chat || !chat.id) continue;
        if (isChatPrivate(chat, matchers)) {
          knownPrivateChatIds.add(String(chat.id));
          continue;
        }
        knownPrivateChatIds.delete(String(chat.id));
        visible.push(chat);
      }
    }
    return { visible, matchers };
  }

  async function resolveVisibleChat(chatId: string): Promise<GatewayChatInput | null> {
    const matchers = await getPrivateMatchers();
    let chat: GatewayChatInput | null = (typeof deps.getChat === 'function' ? await deps.getChat(chatId) : null) || null;
    if (!chat && typeof deps.listChats === 'function') {
      const raw = await deps.listChats();
      if (Array.isArray(raw)) {
        chat = raw.find((c) => c && String(c.id) === String(chatId)) || null;
      }
    }
    if (!chat) return null;
    if (isChatPrivate(chat, matchers)) {
      knownPrivateChatIds.add(String(chat.id));
      return null;
    }
    knownPrivateChatIds.delete(String(chat.id));
    return chat;
  }

  function sanitizeChatDetail(chat: GatewayChatInput): SanitizedChatDetail {
    const rawMessages = Array.isArray(chat.messages) ? chat.messages : [];
    const bounded: SanitizedMessage[] = rawMessages.slice(-maxMessages).map((m, idx) => ({
      id: m.id != null ? String(m.id) : String(idx),
      role: m.role === 'user' ? 'user' : 'assistant',
      text: clipText(m.text ?? m.content ?? '', maxMessageChars),
      timestamp: m.timestamp || null,
      model: m.model ? String(m.model) : null,
    }));
    const pendingApprovals: SanitizedApproval[] = Array.isArray(chat.pendingApprovals)
      ? chat.pendingApprovals.map((a) => ({
          actionId: String(a.actionId || a.id || ''),
          chatId: String(a.chatId || chat.id),
          tool: a.tool ? String(a.tool) : null,
          command: a.command ? clipText(a.command, 2000) : null,
          summary: a.summary ? clipText(a.summary, 2000) : null,
          detail: a.detail ? clipText(a.detail, 2000) : null,
          createdAt: a.createdAt || null,
        }))
      : [];
    const pendingQuestions: SanitizedQuestion[] = Array.isArray(chat.pendingQuestions)
      ? chat.pendingQuestions.map((q) => ({
          id: String(q.id || ''),
          prompt: clipText(q.prompt || q.question || '', 2000),
          options: Array.isArray(q.options) ? q.options.slice(0, 12).map((o) => clipText(o, 200)) : [],
          createdAt: q.createdAt || null,
        }))
      : [];

    return {
      ...summarizeChat({ ...chat, pendingApprovals, pendingQuestions }),
      messages: bounded,
      pendingApprovals,
      pendingQuestions,
    };
  }

  function closeAllSseClients(): void {
    for (const client of Array.from(sseClients)) {
      sseClients.delete(client);
      try {
        client.res.end();
      } catch {
        // Ignore already-closed stream
      }
    }
  }

  function writeSseFrame(res: ServerResponse, eventType: string, payload: unknown): void {
    const safeType = SAFE_EVENT_TYPE_RE.test(String(eventType || '')) ? String(eventType) : 'message';
    const data = JSON.stringify(payload ?? {});
    res.write(`event: ${safeType}\ndata: ${data}\n\n`);
  }

  function broadcast(event: BroadcastEvent | null | undefined): number {
    if (!event || typeof event !== 'object') return 0;
    if (event.private || event.isPrivate || event.projectPrivate) return 0;
    if (event.chatId && knownPrivateChatIds.has(String(event.chatId))) return 0;

    const eventType = String(event.type || event.event || 'chat_update');
    const payload: BroadcastEvent = { ...event };
    delete payload.private;
    delete payload.isPrivate;
    delete payload.projectPrivate;

    let delivered = 0;
    for (const client of Array.from(sseClients)) {
      try {
        writeSseFrame(client.res, eventType, payload);
        delivered++;
      } catch {
        sseClients.delete(client);
      }
    }
    return delivered;
  }

  function rotatePairingCode(): RotatedPairing {
    generatePairingCode();
    return {
      pairUrl: buildPairUrl(),
      qrSvg: buildQrSvg(),
      expiresAt: pairing.expiresAt,
    };
  }

  function revokeAllSessions(): RevokedSessionsResult {
    const revokedCount = sessions.size;
    sessions.clear();
    closeAllSseClients();
    const rotated = rotatePairingCode();
    return {
      revokedCount,
      ...rotated,
    };
  }

  function handlePair(req: IncomingMessage, res: ServerResponse, urlObj: URL): void {
    const ip = clientIp(req);
    const rl = getRateLimitState(ip);
    if (rl.limited) {
      return sendJson(
        res,
        429,
        { error: 'Too many authentication attempts. Try again later.' },
        { 'Retry-After': String(rl.retryAfterSec) }
      );
    }

    const code = urlObj.searchParams.get('code') || '';
    const isFresh = Boolean(pairing.code && !pairing.used && pairing.expiresAt && now() < pairing.expiresAt);
    const isValid = isFresh && timingSafeEqualStr(code, pairing.code);

    if (!isValid) {
      recordAuthFailure(ip);
      return sendJson(res, 403, { error: 'Invalid, used, or expired pairing code.' });
    }

    // Single-use: invalidate pairing code immediately before issuing cookie
    pairing.used = true;
    pairing.code = null;
    pairing.expiresAt = null;

    pruneExpiredSessions();
    while (sessions.size >= maxSessions) {
      const oldest = sessions.entries().next().value;
      if (!oldest) break;
      const [oldToken, oldMeta] = oldest;
      sessions.delete(oldToken);
      for (const client of Array.from(sseClients)) {
        if (client.sessionId === oldMeta.id) {
          sseClients.delete(client);
          try { client.res.end(); } catch {}
        }
      }
    }

    const sessionToken = crypto.randomBytes(32).toString('base64url');
    const sessionId = crypto.randomBytes(8).toString('hex');
    const issuedAt = now();
    sessions.set(sessionToken, {
      id: sessionId,
      createdAt: issuedAt,
      lastSeenAt: issuedAt,
      expiresAt: issuedAt + sessionTtlMs,
      remoteAddress: ip,
      userAgent: clipText(req.headers['user-agent'] || '', 200),
    });

    const maxAgeSec = Math.max(1, Math.floor(sessionTtlMs / 1000));
    const secureAttr = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? '; Secure' : '';
    const cookie = `${SESSION_COOKIE_NAME}=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secureAttr}`;

    applySecurityHeaders(res);
    res.writeHead(302, {
      'Set-Cookie': cookie,
      Location: '/',
      'Content-Length': 0,
    });
    res.end();
  }

  function handleEvents(
    req: IncomingMessage,
    res: ServerResponse,
    auth: { kind: 'master' | 'session'; sessionId: string | null },
  ): void {
    if (sseClients.size >= maxSseClients) {
      return sendJson(res, 429, { error: 'Too many live event streams.' }, { 'Retry-After': '10' });
    }
    applySecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    if (typeof res.flushHeaders === 'function') res.flushHeaders();
    res.write(': connected\n\n');
    writeSseFrame(res, 'ping', { ts: now() });

    const client: SseClient = { res, sessionId: auth.sessionId, kind: auth.kind };
    sseClients.add(client);

    const cleanup = (): void => {
      sseClients.delete(client);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  }

  async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (!isAllowedHostHeader(req.headers.host)) {
      return sendJson(res, 403, { error: 'Invalid Host header.' });
    }
    const method = String(req.method || 'GET').toUpperCase();
    let urlObj: URL;
    try {
      urlObj = new URL(req.url || '/', 'http://localhost');
    } catch {
      return sendJson(res, 400, { error: 'Malformed request URL.' });
    }
    const pathname = urlObj.pathname;

    // 1. Mobile Continuity Web UI
    if (method === 'GET' && pathname === '/') {
      const nonce = crypto.randomBytes(16).toString('base64');
      const html = renderContinuityHtml(nonce);
      applySecurityHeaders(res, { isHtml: true, cspNonce: nonce });
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': Buffer.byteLength(html),
      });
      res.end(html);
      return;
    }

    // 2. Single-use QR Pairing endpoint
    if (method === 'GET' && pathname === '/pair') {
      handlePair(req, res, urlObj);
      return;
    }

    // 3. Authenticated API routes
    if (pathname.startsWith('/api/')) {
      const auth = authenticateRequest(req);
      if (!auth.ok) {
        if (auth.status === 429) {
          return sendJson(
            res,
            429,
            { error: 'Too many authentication attempts. Try again later.' },
            { 'Retry-After': String(auth.retryAfterSec || 60) }
          );
        }
        if (auth.status === 403) {
          return sendJson(res, 403, { error: auth.message || 'Forbidden.' });
        }
        return sendJson(res, 401, { error: 'Authentication required.' });
      }

      if (method === 'GET' && pathname === '/api/events') {
        handleEvents(req, res, auth);
        return;
      }

      if (method === 'GET' && pathname === '/api/chats') {
        const { visible } = await loadVisibleChats();
        const pendingApprovals: SanitizedApproval[] = [];
        for (const chat of visible) {
          if (!Array.isArray(chat.pendingApprovals)) continue;
          for (const a of chat.pendingApprovals) {
            const actionId = String(a?.actionId || a?.id || '').trim();
            if (!actionId) continue;
            pendingApprovals.push({
              actionId,
              chatId: String(a.chatId || chat.id),
              chatTitle: clipText(chat.title || 'Untitled chat', 200),
              tool: a.tool ? String(a.tool) : null,
              command: a.command ? clipText(a.command, 2000) : null,
              summary: a.summary ? clipText(a.summary, 2000) : null,
              detail: a.detail ? clipText(a.detail, 2000) : null,
              createdAt: a.createdAt || null,
            });
          }
        }
        return sendJson(res, 200, { chats: visible.map(summarizeChat), pendingApprovals });
      }

      if (method === 'POST' && pathname === '/api/revoke-all') {
        const result = revokeAllSessions();
        const clearCookie = `${SESSION_COOKIE_NAME}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`;
        return sendJson(res, 200, { ok: true, revokedSessions: result.revokedCount }, { 'Set-Cookie': clearCookie });
      }

      const chatDetailMatch = /^\/api\/chats\/([^/]+)$/.exec(pathname);
      if (method === 'GET' && chatDetailMatch) {
        let chatId: string;
        try {
          chatId = decodeURIComponent(chatDetailMatch[1]);
        } catch {
          return sendJson(res, 400, { error: 'Invalid chat ID.' });
        }
        const chat = await resolveVisibleChat(chatId);
        if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });
        return sendJson(res, 200, sanitizeChatDetail(chat));
      }

      const promptMatch = /^\/api\/chats\/([^/]+)\/prompt$/.exec(pathname);
      if (method === 'POST' && promptMatch) {
        let chatId: string;
        try {
          chatId = decodeURIComponent(promptMatch[1]);
        } catch {
          return sendJson(res, 400, { error: 'Invalid chat ID.' });
        }
        const body = await readJsonBody(req, maxBodyBytes);
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text) return sendJson(res, 400, { error: 'Prompt text is required.' });
        if (text.length > maxPromptChars) {
          return sendJson(res, 400, { error: `Prompt exceeds ${maxPromptChars} character limit.` });
        }
        const chat = await resolveVisibleChat(chatId);
        if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });
        if (typeof deps.sendPrompt !== 'function') {
          return sendJson(res, 501, { error: 'Prompt dispatch is not configured.' });
        }
        const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 80) : undefined;
        const result = await deps.sendPrompt({ chatId, text, model });
        return sendJson(res, 202, { ok: true, chatId, result: result ?? null });
      }

      const approvalMatch = /^\/api\/approvals\/([^/]+)$/.exec(pathname);
      if (method === 'POST' && approvalMatch) {
        let actionId: string;
        try {
          actionId = decodeURIComponent(approvalMatch[1]).trim();
        } catch {
          return sendJson(res, 400, { error: 'Invalid approval action ID.' });
        }
        if (!actionId || actionId.length > 128) {
          return sendJson(res, 400, { error: 'Invalid approval action ID.' });
        }
        const body = await readJsonBody(req, maxBodyBytes);
        if (typeof body.approved !== 'boolean') {
          return sendJson(res, 400, { error: 'Boolean "approved" field is required.' });
        }
        let chatId = typeof body.chatId === 'string' && body.chatId.trim() ? body.chatId.trim() : null;
        if (chatId) {
          const chat = await resolveVisibleChat(chatId);
          if (!chat) return sendJson(res, 404, { error: 'Chat not found.' });
        } else {
          const { visible } = await loadVisibleChats();
          const owner = visible.find((c) => Array.isArray(c.pendingApprovals)
            && c.pendingApprovals.some((a) => String(a?.actionId || a?.id || '').trim() === actionId));
          if (!owner) return sendJson(res, 404, { error: 'Approval request not found or belongs to a private chat.' });
          chatId = String(owner.id);
        }
        if (typeof deps.settleApproval !== 'function') {
          return sendJson(res, 501, { error: 'Approval settlement is not configured.' });
        }
        const always = Boolean(body.always);
        const result = await deps.settleApproval({ actionId, chatId, approved: body.approved, always });
        if (result === false || (result && typeof result === 'object' && result.found === false)) {
          return sendJson(res, 404, { error: 'Approval request not found or already settled.' });
        }
        return sendJson(res, 200, { ok: true, actionId, chatId, approved: body.approved, always, result: result ?? null });
      }

      return sendJson(res, 404, { error: 'API route not found.' });
    }

    return sendJson(res, 404, { error: 'Not found.' });
  }

  function status(): RemoteGatewayStatus {
    pruneExpiredSessions();
    const pairUrl = buildPairUrl();
    return {
      running,
      scope: activeScope,
      host: activeHost,
      port: activePort,
      url: buildBaseUrl(),
      pairUrl,
      qrSvg: pairUrl ? buildQrSvg() : null,
      activeSessions: sessions.size,
      expiresAt: pairUrl ? pairing.expiresAt : null,
    };
  }

  async function start({ scope = 'loopback', port = 0 }: { scope?: string; port?: number } = {}): Promise<RemoteGatewayStatus> {
    if (running) {
      return status();
    }
    const target = resolveBindTarget(scope, typeof deps.networkInterfaces === 'function' ? deps.networkInterfaces() : undefined);
    const listenPort = Number.isInteger(port) && port >= 0 && port <= 65535 ? port : 0;

    const srv = http.createServer((req, res) => {
      Promise.resolve(handleRequest(req, res)).catch((err: unknown) => {
        if (res.headersSent) {
          try { res.end(); } catch {}
          return;
        }
        const rawStatus = err && typeof err === 'object' && 'statusCode' in err ? (err as { statusCode?: unknown }).statusCode : undefined;
        const statusCode = Number.isInteger(rawStatus) ? (rawStatus as number) : 500;
        const errMsg = err instanceof Error ? err.message : String(err);
        const message = statusCode < 500 ? errMsg : 'Internal server error.';
        sendJson(res, statusCode, { error: message });
      });
    });
    srv.headersTimeout = 15_000;
    srv.keepAliveTimeout = 30_000;

    srv.on('connection', (socket: Socket) => {
      openSockets.add(socket);
      socket.once('close', () => openSockets.delete(socket));
    });

    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        srv.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        srv.removeListener('error', onError);
        resolve();
      };
      srv.once('error', onError);
      srv.once('listening', onListening);
      srv.listen(listenPort, target.host);
    });

    const address = srv.address();
    server = srv;
    running = true;
    activeScope = target.scope;
    activeHost = target.host;
    activePort = typeof address === 'object' && address ? address.port : listenPort;

    if (!pairing.code || pairing.used || !pairing.expiresAt || now() >= pairing.expiresAt) {
      generatePairingCode();
    }

    heartbeatTimer = setInterval(() => {
      pruneExpiredSessions();
      if (sseClients.size > 0) {
        broadcast({ type: 'ping', ts: now() });
      }
    }, heartbeatMs);
    if (typeof heartbeatTimer.unref === 'function') heartbeatTimer.unref();

    return status();
  }

  async function stop(): Promise<void> {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    sessions.clear();
    pairing = { code: null, expiresAt: null, used: true };
    closeAllSseClients();

    const srv = server;
    server = null;
    running = false;
    activeHost = null;
    activePort = null;

    if (!srv) return;

    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
      if (typeof srv.closeAllConnections === 'function') {
        srv.closeAllConnections();
      }
      for (const socket of Array.from(openSockets)) {
        try { socket.destroy(); } catch {}
      }
      openSockets.clear();
    });
  }

  return {
    start,
    stop,
    status,
    rotatePairingCode,
    revokeAllSessions,
    broadcast,
    getMasterToken: () => masterToken,
  };
}

module.exports = {
  SESSION_COOKIE_NAME,
  DEFAULT_PAIRING_TTL_MS,
  DEFAULT_SESSION_TTL_MS,
  DEFAULT_RATE_LIMIT_WINDOW_MS,
  DEFAULT_RATE_LIMIT_MAX_ATTEMPTS,
  MAX_SESSIONS,
  MAX_SSE_CLIENTS,
  detectBindTargets,
  resolveBindTarget,
  createRemoteGateway,
};
