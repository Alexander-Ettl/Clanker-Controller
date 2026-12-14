// Typed VS Code webview host bridge singleton.
// Reuses the memoized `acquireVsCodeApi()` shim emitted by extension.js so multiple
// TypeScript modules and legacy scripts share a single VS Code API instance.

export interface VsCodeWebviewApi<State = unknown> {
  postMessage(message: unknown): void;
  getState(): State | undefined;
  setState(state: State): State;
}

declare global {
  interface Window {
    acquireVsCodeApi?: <State = unknown>() => VsCodeWebviewApi<State>;
  }
}

let cachedApi: VsCodeWebviewApi | null = null;

export function getVsCodeApi(): VsCodeWebviewApi | null {
  if (cachedApi) return cachedApi;
  if (typeof window !== 'undefined' && typeof window.acquireVsCodeApi === 'function') {
    cachedApi = window.acquireVsCodeApi();
  }
  return cachedApi;
}

export function postHostMessage(message: Record<string, unknown>): void {
  getVsCodeApi()?.postMessage(message);
}
