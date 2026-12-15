// Ambient TypeScript declarations shared by the classic webview core scripts
// (`main.ts`, `settings.ts`, `launcher.ts`). Kept in a dedicated `.d.ts` file under
// `webview-src/scripts/` so it is automatically included by `tsconfig.scripts.json`
// without colliding with `globals.d.ts`. Classic-script mode (`module: "None"`):
// do NOT add top-level `import` or `export` statements here.

declare const COMPOSER_FEATURES: ReadonlyArray<readonly [string, string, string]>;

interface ClankerContextMenuAction {
  icon?: string;
  text: string;
  hint?: string;
  accent?: string;
  action?: string;
  title?: string;
  selected?: boolean;
  keepOpen?: boolean;
  danger?: boolean;
  disabled?: boolean;
  run?: (btn?: HTMLButtonElement) => void;
}

interface ClankerContextMenuDivider {
  divider: true;
}

interface ClankerContextMenuPair {
  pair: ClankerContextMenuAction[];
}

type ClankerContextMenuEntry =
  | ClankerContextMenuAction
  | ClankerContextMenuDivider
  | ClankerContextMenuPair;

interface ClankerContextMenuBadge {
  text: string;
  tone?: string;
}

interface ClankerContextMenuOptions {
  heading?: string;
  subheading?: string;
  badge?: ClankerContextMenuBadge | null;
  className?: string;
  [key: string]: any;
}

interface ClankerConfirmChoice {
  label: string;
  value: string;
  danger?: boolean;
  primary?: boolean;
}

interface ClankerConfirmOptions {
  title: string;
  body?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
  choices?: ClankerConfirmChoice[];
}

interface ClankerFaultInfo {
  kind?: string;
  title: string;
  detail: string;
  action: string;
  label: string;
  code?: number | string;
}

interface ClankerLoginState {
  stage?: string;
  error?: string;
  url?: string;
  code?: string;
  [key: string]: any;
}

interface ClankerProviderConnection {
  enabled?: boolean;
  unavailable?: boolean;
  settingUp?: boolean;
  usagePending?: boolean;
  fault?: ClankerFaultInfo | null;
  login?: ClankerLoginState | null;
  [key: string]: any;
}

interface ClankerQuotaWindow {
  remaining?: number;
  resetsAt?: number | null;
  windowMinutes?: number;
  windowLabel?: string;
  stale?: boolean;
  assumedReset?: boolean;
  exhausted?: boolean;
  unlimited?: boolean;
  hideRing?: boolean;
  unavailable?: boolean;
  isAcp?: boolean;
  available?: boolean;
  rateLimited?: boolean;
  rateLimitDetail?: string;
  reason?: string;
  detail?: {
    plan?: string;
    used?: number;
    entitlement?: number;
    what?: string;
  };
  context?: {
    used?: number;
    size?: number;
    percent?: number;
  };
  sessionCost?: {
    formatted?: string;
  };
  secondary?: ClankerQuotaWindow | null;
  [key: string]: any;
}

interface ClankerChatSessionSummary {
  id: string;
  title?: string;
  preview?: string;
  state?: 'running' | 'waiting' | string | null;
  selected?: boolean;
  pinned?: boolean;
  pinOrder?: number;
  updatedAt?: string;
  recentUntil?: number | string;
  latestAgent?: string;
  models?: string[];
  projectId?: string;
  projectName?: string;
  projectNames?: string[];
  touchedProjectIds?: string[];
  worktreeBranch?: string;
  branchCount?: number;
  workContext?: {
    categoryId?: string;
    [key: string]: any;
  };
  lastMessage?: {
    role?: string;
    agent?: string;
    text?: string;
  };
  [key: string]: any;
}

interface ClankerChatFolder {
  id: string;
  name: string;
  chatIds?: string[];
  pinned?: boolean;
  pinnedAt?: number;
  updatedAt?: string;
  createdAt?: string;
}

interface ClankerUpdateEntry {
  agent: string;
  app?: boolean;
  name: string;
  from?: string;
  to?: string;
  state: 'pending' | 'running' | 'done' | 'failed';
  startedAt?: number;
  estimateMs?: number;
  progress?: number;
  queued?: boolean;
  frozen?: number;
  text?: string;
  row?: HTMLSpanElement;
  bar?: HTMLElement | null;
  pct?: HTMLElement | null;
  ver?: HTMLElement | null;
}

interface ClankerModelCardElement extends HTMLDivElement {
  _fault?: ClankerFaultInfo | null;
}

interface ClankerNoticeItem {
  tone: 'busy' | 'error' | 'ok';
  key?: string;
  title: string;
  detail: string;
}

interface ClankerHistoryPeekOptions {
  parentProjectId?: string | null;
}

interface ClankerSettingsApi {
  showTab(tab?: string): void;
  cliStatus?(data: any): void;
  cliConnections?(data: any): void;
  usageData?(data: any): void;
  [key: string]: any;
}

interface ClankerHostMessage {
  type: string;
  [key: string]: any;
}

interface ClankerAttachmentItem {
  id?: string;
  name?: string;
  path?: string;
  mime?: string;
  type?: string;
  kind?: string;
  size?: number;
  dataUrl?: string;
  previewUrl?: string;
  text?: string;
  source?: string;
  [key: string]: any;
}

interface ClankerPreviewElement extends HTMLElement {
  _preview?: any;
  _attachment?: ClankerAttachmentItem;
  _lastD?: string;
  _iconKey?: string;
  _cleanup?: () => void;
  [key: string]: any;
}

interface ClankerCliStatusState {
  versions: Record<string, any>;
  updating: Record<string, any>;
  notes: Record<string, any>;
  fetched: any[];
  modelErrors: Record<string, any>;
  favorites: string[];
  catalog: any[];
  prompts: Record<string, any>;
  modelsBusy: boolean;
  modelSettings?: Record<string, any>;
  checking?: boolean;
  apps?: Record<string, any>;
  appUpdating?: Record<string, any>;
  appNotes?: Record<string, any>;
  bundled?: string[];
  updates?: string[];
  [key: string]: any;
}

interface ClankerRemoteGatewayStatus {
  running: boolean;
  scope?: string;
  pairUrl?: string | null;
  qrSvg?: string | null;
  activeSessions?: number;
  expiresAt?: number | null;
  url?: string | null;
  [key: string]: any;
}

interface ClankerKnowledgeState {
  sources: any[];
  projects: any[];
  syncMinutes: number;
  root: string;
  currentProjectId: string | null;
  actionError?: { id?: string; action?: string; text?: string } | null;
}

interface ClankerDecisionEngineState {
  decisionBackend?: string;
  localDecision?: any;
}

interface ClankerCadOrientationExtra {
  yaw?: number;
  pitch?: number;
}

interface ClankerWebviewState {
  railExpandedProjectIds?: string[];
  railExpandedProjectId?: string;
  railExpandedFolderIds?: string[];
  railExpandedFolderId?: string;
  queueSkeletonCount?: number;
  autoVerify?: boolean;
  modelId?: string;
  chatId?: string;
  agents?: Record<string, any[]>;
  queues?: Record<string, any[]>;
  queue?: { chatId?: string; turns?: any[] };
  [key: string]: any;
}

interface ClankerBubbleElement extends HTMLDivElement {
  _raw?: string;
}

interface ClankerQueueRowElement extends HTMLElement {
  queueEntry?: any;
  _queueSearchHit?: any;
  _queueBaseText?: string;
  queueTextRenderKey?: string;
}

interface ClankerToolFrameElement extends HTMLDivElement {
  paint?: () => void;
}

interface ClankerThoughtFoldElement extends HTMLDetailsElement {
  _rawThought?: string;
  _truncatedLength?: number;
}

interface ClankerToolCardElement extends HTMLDetailsElement {
  _questions?: any;
}

interface ClankerProjectItemElement extends HTMLDivElement {
  _startFolderRename?: () => void;
}

interface ClankerPinButtonElement extends HTMLButtonElement {
  syncPin?: () => void;
}

interface ClankerAttachmentChipElement extends HTMLDivElement {
  _attachment?: ClankerAttachmentItem;
  _syncChip?: () => void;
  _previewAttachment?: (close: () => void) => any;
}

interface ClankerHydrateFragment extends DocumentFragment {
  _bubblesToHydrate?: any[];
}


