// Shared ambient browser / VS Code webview declarations for classic webview scripts.
// As individual scripts are migrated into `webview-src/scripts/*.ts`, refine their
// cross-script globals here so `tsc --noEmit` verifies every boundary cleanly.

interface VsCodeWebviewApi {
  postMessage(message: unknown): void;
  getState<T = unknown>(): T | undefined;
  setState<T = unknown>(state: T): T;
}

declare function acquireVsCodeApi(): VsCodeWebviewApi;

interface Window {
  [key: string]: any;
}
