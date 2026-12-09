'use strict';

/**
 * Pure-JS, zero-dependency ISO/IEC 18004 QR Code generator (Byte mode, Versions 1-6, ECC L/M).
 * Supports up to 106 UTF-8 bytes at ECC M (134 bytes at ECC L), ideal for LAN / Tailscale
 * pairing URLs such as `http://100.x.y.z:PORT/pair?code=...`.
 */

const ECC_FORMAT_BITS = {
  L: 0b01,
  M: 0b00,
};

// ISO/IEC 18004 Table 9 codeword & block parameters for Versions 1-6 (ECC L & M).
const VERSION_TABLE = {
  L: [
    { version: 1, totalCodewords: 26, ecPerBlock: 7, blocks: 1 },
    { version: 2, totalCodewords: 44, ecPerBlock: 10, blocks: 1 },
    { version: 3, totalCodewords: 70, ecPerBlock: 15, blocks: 1 },
    { version: 4, totalCodewords: 100, ecPerBlock: 20, blocks: 1 },
    { version: 5, totalCodewords: 134, ecPerBlock: 26, blocks: 1 },
    { version: 6, totalCodewords: 172, ecPerBlock: 18, blocks: 2 },
  ],
  M: [
    { version: 1, totalCodewords: 26, ecPerBlock: 10, blocks: 1 },
    { version: 2, totalCodewords: 44, ecPerBlock: 16, blocks: 1 },
    { version: 3, totalCodewords: 70, ecPerBlock: 26, blocks: 1 },
    { version: 4, totalCodewords: 100, ecPerBlock: 18, blocks: 2 },
    { version: 5, totalCodewords: 134, ecPerBlock: 24, blocks: 2 },
    { version: 6, totalCodewords: 172, ecPerBlock: 16, blocks: 4 },
  ],
};

// GF(256) lookup tables using ISO/IEC 18004 primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = value;
    GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

const rsGenCache = new Map();

function rsGenerator(degree) {
  const cached = rsGenCache.get(degree);
  if (cached) return cached;
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  rsGenCache.set(degree, poly);
  return poly;
}

function rsRemainder(dataBlock, ecCount) {
  const gen = rsGenerator(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < dataBlock.length; i++) {
    const factor = dataBlock[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

function normalizeEcc(ecc) {
  const level = String(ecc || 'M').toUpperCase();
  if (!VERSION_TABLE[level]) {
    throw new RangeError(`Unsupported QR ECC level "${ecc}". Expected "L" or "M".`);
  }
  return level;
}

function selectVersion(byteLength, ecc) {
  const specs = VERSION_TABLE[ecc];
  for (const spec of specs) {
    const dataCodewords = spec.totalCodewords - spec.ecPerBlock * spec.blocks;
    // Byte mode header for Versions 1-9: 4-bit mode indicator + 8-bit character count = 12 bits.
    const maxBytes = Math.floor((dataCodewords * 8 - 12) / 8);
    if (byteLength <= maxBytes) {
      return { ...spec, dataCodewords, maxBytes };
    }
  }
  const largest = specs[specs.length - 1];
  const maxBytes = Math.floor(((largest.totalCodewords - largest.ecPerBlock * largest.blocks) * 8 - 12) / 8);
  throw new RangeError(
    `QR payload too long (${byteLength} UTF-8 bytes; max ${maxBytes} bytes for Version 6 ECC ${ecc}).`
  );
}

function encodeDataCodewords(bytes, dataCodewords) {
  const totalBits = dataCodewords * 8;
  const bits = [];
  const pushBits = (value, count) => {
    for (let i = count - 1; i >= 0; i--) {
      bits.push((value >> i) & 1);
    }
  };

  // Mode indicator: 0100 (Byte mode)
  pushBits(0b0100, 4);
  // Character count indicator (8 bits for Versions 1-9)
  pushBits(bytes.length, 8);
  // Payload bytes
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8);
  }
  // Terminator (up to 4 zero bits)
  const terminatorLen = Math.min(4, totalBits - bits.length);
  for (let i = 0; i < terminatorLen; i++) bits.push(0);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) bits.push(0);

  const out = new Uint8Array(dataCodewords);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i + j];
    out[byteIdx++] = b;
  }

  // Alternating pad codewords 0xEC, 0x11
  let padToggle = 0;
  while (byteIdx < dataCodewords) {
    out[byteIdx++] = padToggle === 0 ? 0xec : 0x11;
    padToggle ^= 1;
  }
  return out;
}

function buildFinalCodewords(dataCodewords, spec) {
  const { blocks, ecPerBlock, totalCodewords } = spec;
  const dataPerBlock = dataCodewords.length / blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < blocks; b++) {
    const start = b * dataPerBlock;
    const chunk = dataCodewords.subarray(start, start + dataPerBlock);
    dataBlocks.push(chunk);
    ecBlocks.push(rsRemainder(chunk, ecPerBlock));
  }

  const interleaved = new Uint8Array(totalCodewords);
  let pos = 0;
  for (let i = 0; i < dataPerBlock; i++) {
    for (let b = 0; b < blocks; b++) {
      interleaved[pos++] = dataBlocks[b][i];
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (let b = 0; b < blocks; b++) {
      interleaved[pos++] = ecBlocks[b][i];
    }
  }
  return interleaved;
}

function createGrid(size, fill = false) {
  return Array.from({ length: size }, () => new Array(size).fill(fill));
}

function drawFinderPattern(modules, isFunction, top, left) {
  const size = modules.length;
  for (let dr = -1; dr <= 7; dr++) {
    const r = top + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 7; dc++) {
      const c = left + dc;
      if (c < 0 || c >= size) continue;
      let dark = false;
      if (dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6) {
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        dark = dist !== 2;
      }
      modules[r][c] = dark;
      isFunction[r][c] = true;
    }
  }
}

function drawAlignmentPattern(modules, isFunction, centerRow, centerCol) {
  for (let dr = -2; dr <= 2; dr++) {
    for (let dc = -2; dc <= 2; dc++) {
      const dist = Math.max(Math.abs(dr), Math.abs(dc));
      modules[centerRow + dr][centerCol + dc] = dist !== 1;
      isFunction[centerRow + dr][centerCol + dc] = true;
    }
  }
}

function reserveFunctionPatterns(version) {
  const size = 17 + 4 * version;
  const modules = createGrid(size, false);
  const isFunction = createGrid(size, false);

  // 3 Finder patterns + 1-module white separators
  drawFinderPattern(modules, isFunction, 0, 0);
  drawFinderPattern(modules, isFunction, 0, size - 7);
  drawFinderPattern(modules, isFunction, size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    const dark = i % 2 === 0;
    modules[6][i] = dark;
    isFunction[6][i] = true;
    modules[i][6] = dark;
    isFunction[i][6] = true;
  }

  // Alignment pattern for Versions 2-6 (single non-overlapping center at 4*version + 10)
  if (version >= 2) {
    const center = 4 * version + 10;
    drawAlignmentPattern(modules, isFunction, center, center);
  }

  // Fixed dark module at (4*version + 9, 8)
  modules[4 * version + 9][8] = true;
  isFunction[4 * version + 9][8] = true;

  // Reserve format information cells (populated per candidate mask)
  for (let i = 0; i <= 5; i++) isFunction[i][8] = true;
  isFunction[7][8] = true;
  isFunction[8][8] = true;
  isFunction[8][7] = true;
  for (let i = 0; i <= 5; i++) isFunction[8][i] = true;
  for (let i = 0; i < 8; i++) isFunction[8][size - 1 - i] = true;
  for (let i = 0; i < 7; i++) isFunction[size - 7 + i][8] = true;

  return { size, modules, isFunction };
}

function placeCodewords(modules, isFunction, codewords) {
  const size = modules.length;
  const totalBits = codewords.length * 8;
  let bitIdx = 0;
  let upward = true;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // Skip vertical timing column
    for (let step = 0; step < size; step++) {
      const row = upward ? size - 1 - step : step;
      for (let j = 0; j < 2; j++) {
        const col = right - j;
        if (!isFunction[row][col]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
          }
          modules[row][col] = dark;
          bitIdx++;
        }
      }
    }
    upward = !upward;
  }
}

function computeFormatBits(ecc, mask) {
  const data = (ECC_FORMAT_BITS[ecc] << 3) | (mask & 0b111);
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function drawFormatBits(modules, ecc, mask) {
  const size = modules.length;
  const bits = computeFormatBits(ecc, mask);
  const bit = (i) => ((bits >> i) & 1) === 1;

  // Copy 1 (around top-left finder)
  for (let i = 0; i <= 5; i++) modules[i][8] = bit(i);
  modules[7][8] = bit(6);
  modules[8][8] = bit(7);
  modules[8][7] = bit(8);
  for (let i = 9; i < 15; i++) modules[8][14 - i] = bit(i);

  // Copy 2 (top-right and bottom-left)
  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = bit(i);
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = bit(i);
}

function maskMatches(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(baseModules, isFunction, ecc, mask) {
  const size = baseModules.length;
  const masked = createGrid(size, false);
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const bit = baseModules[r][c];
      masked[r][c] = !isFunction[r][c] && maskMatches(mask, r, c) ? !bit : bit;
    }
  }
  drawFormatBits(masked, ecc, mask);
  return masked;
}

function hasFinderLikeAt(line, start) {
  // 10111010000 or 00001011101
  const p1 = [true, false, true, true, true, false, true, false, false, false, false];
  const p2 = [false, false, false, false, true, false, true, true, true, false, true];
  let m1 = true;
  let m2 = true;
  for (let i = 0; i < 11; i++) {
    const v = line[start + i];
    if (v !== p1[i]) m1 = false;
    if (v !== p2[i]) m2 = false;
    if (!m1 && !m2) return false;
  }
  return m1 || m2;
}

function computePenalty(modules) {
  const size = modules.length;
  let penalty = 0;

  // Rule 1 & Rule 3 across rows
  for (let r = 0; r < size; r++) {
    const row = modules[r];
    let runColor = row[0];
    let runLen = 1;
    for (let c = 1; c < size; c++) {
      if (row[c] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = row[c];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);

    for (let c = 0; c <= size - 11; c++) {
      if (hasFinderLikeAt(row, c)) penalty += 40;
    }
  }

  // Rule 1 & Rule 3 across columns
  const colBuf = new Array(size);
  for (let c = 0; c < size; c++) {
    for (let r = 0; r < size; r++) colBuf[r] = modules[r][c];
    let runColor = colBuf[0];
    let runLen = 1;
    for (let r = 1; r < size; r++) {
      if (colBuf[r] === runColor) {
        runLen++;
      } else {
        if (runLen >= 5) penalty += 3 + (runLen - 5);
        runColor = colBuf[r];
        runLen = 1;
      }
    }
    if (runLen >= 5) penalty += 3 + (runLen - 5);

    for (let r = 0; r <= size - 11; r++) {
      if (hasFinderLikeAt(colBuf, r)) penalty += 40;
    }
  }

  // Rule 2: 2x2 uniform blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c];
      if (modules[r][c + 1] === color && modules[r + 1][c] === color && modules[r + 1][c + 1] === color) {
        penalty += 3;
      }
    }
  }

  // Rule 4: dark/light balance
  let darkCount = 0;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) darkCount++;
    }
  }
  const total = size * size;
  const k = Math.floor((Math.abs(darkCount * 2 - total) * 10) / total);
  penalty += k * 10;

  return penalty;
}

/**
 * Encodes `text` into a QR Code boolean matrix (Versions 1-6, Byte mode).
 * @param {string} text
 * @param {{ ecc?: 'L' | 'M' }} [options]
 * @returns {{ version: number, size: number, ecc: 'L' | 'M', mask: number, matrix: boolean[][] }}
 */
function encodeQrMatrix(text, { ecc = 'M' } = {}) {
  if (typeof text !== 'string') {
    throw new TypeError('QR text must be a string.');
  }
  const level = normalizeEcc(ecc);
  const bytes = Buffer.from(text, 'utf8');
  const spec = selectVersion(bytes.length, level);
  const dataCodewords = encodeDataCodewords(bytes, spec.dataCodewords);
  const finalCodewords = buildFinalCodewords(dataCodewords, spec);

  const { size, modules, isFunction } = reserveFunctionPatterns(spec.version);
  placeCodewords(modules, isFunction, finalCodewords);

  let bestMask = 0;
  let bestMatrix = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = applyMask(modules, isFunction, level, mask);
    const score = computePenalty(candidate);
    if (score < bestPenalty) {
      bestPenalty = score;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }

  return {
    version: spec.version,
    size,
    ecc: level,
    mask: bestMask,
    matrix: bestMatrix,
  };
}

function sanitizeSvgColor(value, fallback) {
  const str = String(value || '').trim();
  return /^[#a-zA-Z0-9(),.\s%-]{1,40}$/.test(str) ? str : fallback;
}

/**
 * Renders `text` as a crisp, self-contained `<svg>` QR code with 4-module quiet zone.
 * @param {string} text
 * @param {{ ecc?: 'L' | 'M', size?: number, quietZone?: number, dark?: string, light?: string }} [options]
 * @returns {string}
 */
function renderQrSvg(text, { ecc = 'M', size = 200, quietZone = 4, dark = '#000000', light = '#ffffff' } = {}) {
  const qr = encodeQrMatrix(text, { ecc });
  const qz = Number.isInteger(quietZone) && quietZone >= 0 && quietZone <= 16 ? quietZone : 4;
  const px = Number.isFinite(size) && size > 0 ? Math.round(size) : 200;
  const viewSize = qr.size + qz * 2;
  const darkColor = sanitizeSvgColor(dark, '#000000');
  const lightColor = sanitizeSvgColor(light, '#ffffff');

  const segments = [];
  for (let r = 0; r < qr.size; r++) {
    const row = qr.matrix[r];
    let c = 0;
    while (c < qr.size) {
      if (!row[c]) {
        c++;
        continue;
      }
      const start = c;
      while (c < qr.size && row[c]) c++;
      const runLen = c - start;
      segments.push(`M${start + qz} ${r + qz}h${runLen}v1h-${runLen}z`);
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" ` +
    `width="${px}" height="${px}" role="img" aria-label="QR Code" shape-rendering="crispEdges">` +
    `<rect width="100%" height="100%" fill="${lightColor}"/>` +
    `<path fill="${darkColor}" d="${segments.join('')}"/>` +
    `</svg>`
  );
}

module.exports = {
  encodeQrMatrix,
  renderQrSvg,
};
