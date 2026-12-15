'use strict';

const fs = require('node:fs/promises');

function imageSize(bytes, ext) {
  const size = (width, height) => width > 0 && height > 0 ? { width, height } : null;
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return size(bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  if (bytes.length >= 10 && /^GIF8[79]a$/.test(bytes.toString('ascii', 0, 6))) {
    return size(bytes.readUInt16LE(6), bytes.readUInt16LE(8));
  }
  if (bytes.length >= 26 && bytes.toString('ascii', 0, 2) === 'BM' && bytes.readUInt32LE(14) >= 40) {
    return size(bytes.readInt32LE(18), Math.abs(bytes.readInt32LE(22)));
  }
  if (bytes.length >= 30 && bytes.toString('ascii', 8, 16) === 'WEBPVP8X') {
    return size(bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1);
  }
  if (bytes.length >= 30 && bytes.toString('ascii', 8, 12) === 'WEBP') {
    const chunk = bytes.toString('ascii', 12, 16);
    if (chunk === 'VP8 ' && bytes.readUIntLE(23, 3) === 0x2a019d) {
      return size(bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff);
    }
    if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes.readUInt32LE(21);
      return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
  }
  if (ext === '.svg') {
    const root = bytes.toString('utf8').match(/<svg\b[^>]*>/i)?.[0];
    if (!root) return null;
    const dimension = (name) => Number(root.match(new RegExp(`\\s${name}=["']([\\d.]+)(?:px)?["']`, 'i'))?.[1]);
    const viewBox = root.match(/\sviewBox=["']([^"']+)["']/i)?.[1].trim().split(/[\s,]+/).map(Number);
    return size(dimension('width'), dimension('height')) || (viewBox?.length === 4 ? size(viewBox[2], viewBox[3]) : null);
  }
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let offset = 2;
  while (offset + 4 <= bytes.length && bytes[offset] === 0xff) {
    const marker = bytes[offset + 1];
    if (marker === 0xff) { offset++; continue; }
    if (marker === 0xda || marker === 0xd9) break;
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) break;
    if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8 && offset + 9 <= bytes.length) {
      return size(bytes.readUInt16BE(offset + 7), bytes.readUInt16BE(offset + 5));
    }
    offset += 2 + length;
  }
  return null;
}

async function readPreviewImageSize(file, ext) {
  const handle = await fs.open(file, 'r');
  try {
    // Limit metadata I/O even when a JPEG starts with large EXIF or ICC segments.
    const header = Buffer.alloc(128 * 1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return imageSize(header.subarray(0, bytesRead), ext);
  } finally {
    await handle.close();
  }
}

module.exports = { imageSize, readPreviewImageSize };
