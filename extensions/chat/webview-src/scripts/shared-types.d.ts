// Ambient declarations for dual-use UMD/shared webview scripts under `webview-src/scripts/*.ts`.
// Kept in a dedicated `.d.ts` file so sibling webview declarations stay untouched.
// Classic-script mode (`module: "None"`): do NOT add top-level `import` or `export` statements here.

declare const require: ((id: string) => any) | undefined;

declare const Buffer: ({
  new (...args: any[]): Uint8Array & { toString(encoding?: string): string };
  (...args: any[]): Uint8Array & { toString(encoding?: string): string };
  from(data: any, encoding?: string): Uint8Array & { toString(encoding?: string): string };
  byteLength(str: string, encoding?: string): number;
  isBuffer?(value: unknown): boolean;
}) | undefined;
