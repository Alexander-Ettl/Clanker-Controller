'use strict';

import type { Chat, ChatMessage, ToolEvent, ToolOutputRef } from '../types/chat';

const fs = require('node:fs') as typeof import('node:fs');
const path = require('node:path') as typeof import('node:path');
const crypto = require('node:crypto') as typeof import('node:crypto');
const zlib = require('node:zlib') as typeof import('node:zlib');

interface KnownOutput {
  ref: ToolOutputRef;
  text?: string;
  get?: () => string;
}

const FORMAT = 'clanker-tool-output-v1';
const THRESHOLD = 16 * 1024;
const CACHE_BYTES = 4 * 1024 * 1024;
const LAZY_REF = Symbol('clankerToolOutputRef');
const hash = (text: string): string => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

/** Returns the blob reference for an unloaded lazy tool output without reading disk, else null. */
function lazyOutputRef(event: ToolEvent | undefined): ToolOutputRef | null {
  if (!event || typeof event !== 'object') return null;
  const getter = Object.getOwnPropertyDescriptor(event, 'output')?.get;
  return getter && LAZY_REF in getter ? ((getter as any)[LAZY_REF] as ToolOutputRef) : null;
}

// Snapshots and backups share immutable, lossless blobs. Never garbage-collect them
// without tracing backups, forks and all other conversation references first.
class ToolOutputStore {
  dir: string;
  references: WeakMap<ToolEvent, KnownOutput>;
  cache: Map<string, string>;
  verified: Set<string>;
  bytes: number;

  constructor(chatDir: string) {
    this.dir = path.join(chatDir, 'tool-output');
    this.references = new WeakMap();
    this.cache = new Map();
    this.verified = new Set(); // immutable blob hashes already confirmed on disk
    this.bytes = 0;
  }

  /** Drops cached decompressed tool outputs to reclaim RAM under memory pressure. */
  clearCache(): void {
    this.cache.clear();
    this.verified.clear();
    this.bytes = 0;
  }

  hasBlob(ref: ToolOutputRef): boolean {
    if (this.verified.has(ref.sha256)) return true;
    if (!fs.existsSync(this.file(ref))) return false;
    this.verified.add(ref.sha256);
    return true;
  }

  /** Returns already-cached text for `ref` without touching disk, or null. */
  peek(ref: ToolOutputRef): string | null {
    const cached = this.cache.get(ref.sha256);
    return cached !== undefined ? cached : null;
  }

  file(ref: ToolOutputRef | undefined): string {
    if (!ref || !/^[a-f0-9]{64}$/.test(ref.sha256) || !Number.isSafeInteger(ref.bytes) || ref.bytes < 0) throw new Error('Invalid tool output reference');
    return path.join(this.dir, `${ref.sha256}.gz`);
  }

  read(ref: ToolOutputRef): string {
    const file = this.file(ref);
    const cached = this.cache.get(ref.sha256);
    if (cached !== undefined) {
      this.cache.delete(ref.sha256); this.cache.set(ref.sha256, cached);
      return cached;
    }
    let text: string;
    try {
      text = zlib.gunzipSync(fs.readFileSync(file)).toString('utf8');
    } catch (error) {
      this.verified.delete(ref.sha256);
      throw error;
    }
    if (Buffer.byteLength(text) !== ref.bytes || hash(text) !== ref.sha256) {
      this.verified.delete(ref.sha256);
      throw new Error('Damaged tool output: ' + ref.sha256);
    }
    const bytes = text.length * 2;
    if (bytes <= CACHE_BYTES) {
      while (this.bytes + bytes > CACHE_BYTES && this.cache.size) {
        const oldest = this.cache.keys().next().value as string;
        this.bytes -= (this.cache.get(oldest) || '').length * 2; this.cache.delete(oldest);
      }
      this.cache.set(ref.sha256, text); this.bytes += bytes;
    }
    return text;
  }

  write(text: string): ToolOutputRef {
    const ref: ToolOutputRef = { sha256: hash(text), bytes: Buffer.byteLength(text) };
    const file = this.file(ref);
    if (fs.existsSync(file)) { this.verified.add(ref.sha256); this.read(ref); return ref; }
    fs.mkdirSync(this.dir, { recursive: true });
    const temp = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      const fd = fs.openSync(temp, 'wx');
      try { fs.writeFileSync(fd, zlib.gzipSync(text, { level: 3 })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      fs.renameSync(temp, file);
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp); }
    this.verified.add(ref.sha256);
    return ref;
  }

  /** The chat with large tool output moved to blobs; the chat itself is not changed. */
  encode(chat: Chat): Chat {
    return { ...chat, storageFormat: FORMAT, messages: chat.messages.map((message: ChatMessage) => {
      if (message.role !== 'tool' || !message.event) return message;
      const event = message.event;
      const known = this.references.get(event);
      let ref: ToolOutputRef;
      if (known?.get && Object.getOwnPropertyDescriptor(event, 'output')?.get === known.get) ref = known.ref;
      else {
        const text = event.output;
        if (known && known.text === text && this.hasBlob(known.ref)) ref = known.ref;
        else {
          if (typeof text !== 'string' || Buffer.byteLength(text) < THRESHOLD) return message;
          // Lone UTF-16 surrogates do not round-trip through UTF-8. Keep those inline.
          if (Buffer.from(text).toString('utf8') !== text) return message;
          ref = this.write(text);
        }
        this.references.set(event, { text, ref });
      }
      if (!this.hasBlob(ref)) throw new Error('Missing tool output: ' + ref.sha256);
      const { output, ...rest } = Object.getOwnPropertyDescriptors(event);
      const stored: ToolEvent = Object.defineProperties({}, rest);
      stored.outputBlob = ref;
      return { ...message, event: stored };
    }) };
  }

  decode(chat: Chat): Chat {
    if (chat.storageFormat !== FORMAT) return chat;
    delete chat.storageFormat;
    for (const message of chat.messages) {
      const event = message.role === 'tool' ? message.event : undefined;
      if (!event?.outputBlob) continue;
      const ref = event.outputBlob;
      this.file(ref); // validate before installing a lazy accessor
      delete event.outputBlob;
      this.attach(event, ref);
    }
    return chat;
  }

  attach(event: ToolEvent, ref: ToolOutputRef): void {
    const get = (): string => this.read(ref);
    Object.defineProperty(get, LAZY_REF, { value: ref });
    Object.defineProperty(event, 'output', { enumerable: true, configurable: true, get,
      set(value: unknown) { Object.defineProperty(this, 'output', { value, enumerable: true, configurable: true, writable: true }); } });
    this.references.set(event, { ref, get });
  }

  release(chat: Chat): void {
    // Only release text after the referencing snapshot is durable. A tool may
    // have changed while an asynchronous checkpoint was writing its older value.
    for (const message of chat.messages) {
      const event = message.role === 'tool' ? message.event : undefined;
      const known = event && this.references.get(event);
      const descriptor = event ? Object.getOwnPropertyDescriptor(event, 'output') : undefined;
      if (known && !known.get && descriptor?.configurable && descriptor.value === known.text) this.attach(event, known.ref);
    }
  }
}

module.exports = { ToolOutputStore, THRESHOLD, CACHE_BYTES, lazyOutputRef };
