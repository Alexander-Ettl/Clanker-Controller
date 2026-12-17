
declare const require: ((id: string) => any) | undefined;

declare const Buffer: ({
  new (...args: any[]): Uint8Array & { toString(encoding?: string): string };
  (...args: any[]): Uint8Array & { toString(encoding?: string): string };
  from(data: any, encoding?: string): Uint8Array & { toString(encoding?: string): string };
  byteLength(str: string, encoding?: string): number;
  isBuffer?(value: unknown): boolean;
}) | undefined;
