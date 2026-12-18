// The same production webview, but synthetic map specimens cannot contact providers, fetch
// remote tiles or navigate forms. Set the policy in the child document before any scripts.
export function atlasSpecimenPage(html: string): string {
  const csp = "default-src 'self'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' blob: data:; worker-src 'self' blob:; frame-src 'none'; form-action 'none'; base-uri 'self'";
  return html.replace('<head>', '<head><meta http-equiv="Content-Security-Policy" content="'+csp+'">');
}
