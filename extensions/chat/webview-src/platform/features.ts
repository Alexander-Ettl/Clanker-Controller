// Capability detection for modern HTML/CSS platform features used across Clanker Controller's webview.
// Keeps progressive enhancement explicit across VS Code 1.85+ (Chromium 114) through 1.107+ (Chromium 142).

export interface WebviewFeatures {
  readonly nativeDialog: boolean;
  readonly nativePopover: boolean;
  readonly cssAnchor: boolean;
  readonly fieldSizing: boolean;
  readonly interpolateSize: boolean;
  readonly lightDark: boolean;
}

export function detectWebviewFeatures(): WebviewFeatures {
  const hasCss = typeof CSS !== 'undefined' && typeof CSS.supports === 'function';
  const hasDoc = typeof document !== 'undefined';
  const nativeDialog = hasDoc && typeof HTMLDialogElement !== 'undefined'
    && typeof HTMLDialogElement.prototype.showModal === 'function';
  const nativePopover = hasDoc && typeof HTMLElement !== 'undefined'
    && typeof HTMLElement.prototype.showPopover === 'function';
  return {
    nativeDialog,
    nativePopover,
    cssAnchor: hasCss && CSS.supports('position-area', 'block-end'),
    fieldSizing: hasCss && CSS.supports('field-sizing', 'content'),
    interpolateSize: hasCss && CSS.supports('interpolate-size', 'allow-keywords'),
    lightDark: hasCss && CSS.supports('color', 'light-dark(#000, #fff)'),
  };
}
