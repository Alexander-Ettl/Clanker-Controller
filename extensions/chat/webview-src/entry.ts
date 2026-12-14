// Clanker Controller Webview TypeScript + Preact Runtime Entry (UI-01 Phase 2).
// Exposes typed platform, bridge, incremental Markdown, and Preact/@preact/signals islands
// onto `window.ClankerUi` so migrated islands and legacy main.js/settings.js coexist cleanly.

import { getVsCodeApi, postHostMessage } from './bridge/vscode';
import {
  mountSettingsModelPrompts,
  type SettingsPromptsProps,
} from './islands/settings-model-prompts';
import {
  mountWorktreePopover,
  unmountWorktreePopover,
  type WorktreePopoverCallbacks,
  type WorktreePopoverPayload,
} from './islands/worktree-popover';
import { NO_INCREMENTAL, paragraphCut, stableCut } from './markdown/stable-cut';
import { showConfirmDialog } from './platform/confirm-dialog';
import { detectWebviewFeatures, type WebviewFeatures } from './platform/features';
import { lazyLoader, type LazyLoaderApi } from './platform/lazy-loader';

export interface ClankerUiRuntime {
  readonly version: number;
  readonly framework: 'preact+signals';
  readonly features: WebviewFeatures;
  readonly vscode: {
    getVsCodeApi: typeof getVsCodeApi;
    postHostMessage: typeof postHostMessage;
  };
  readonly markdown: {
    readonly NO_INCREMENTAL: RegExp;
    paragraphCut: typeof paragraphCut;
    stableCut: typeof stableCut;
  };
  readonly dialog: {
    showConfirmDialog: typeof showConfirmDialog;
  };
  readonly worktreePopover: {
    mount: (container: HTMLElement, payload: WorktreePopoverPayload, callbacks: WorktreePopoverCallbacks) => void;
    unmount: typeof unmountWorktreePopover;
  };
  readonly settingsPrompts: {
    mount: (promptListEl: HTMLElement, retiredListEl: HTMLElement | null, props: SettingsPromptsProps) => void;
  };
  readonly lazy: LazyLoaderApi;
}

declare global {
  interface Window {
    ClankerUi?: ClankerUiRuntime;
  }
}

const runtime: ClankerUiRuntime = {
  version: 3,
  framework: 'preact+signals',
  features: detectWebviewFeatures(),
  vscode: { getVsCodeApi, postHostMessage },
  markdown: { NO_INCREMENTAL, paragraphCut, stableCut },
  dialog: { showConfirmDialog },
  worktreePopover: {
    mount: mountWorktreePopover,
    unmount: unmountWorktreePopover,
  },
  settingsPrompts: {
    mount: mountSettingsModelPrompts,
  },
  lazy: lazyLoader,
};

if (typeof window !== 'undefined') {
  window.ClankerUi = runtime;
  window.clankerLazy = lazyLoader;
}

export default runtime;
