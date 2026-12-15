/* Zero-dependency binary/archive parsers for legacy Office (.doc, .xls), OpenXML helpers (.docx, .pptx),
   and Apple iWork (.pages, .numbers, .key). Runs in both browser webview (window.officeParsers) and Node tests. */
(() => {
  'use strict';

  const MAX_ROWS = 200;
  const MAX_COLS = 40;
  const MAX_BLOCKS = 600;
  const MAX_DECOMPRESSED = 16 * 1024 * 1024;

  const IMAGE_MIMES = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
  };

  function mimeForImage(name) {
    const ext = (/\.([a-z0-9]+)$/i.exec(String(name || ''))?.[1] || '').toLowerCase();
    return IMAGE_MIMES[ext] || null;
  }

  /** Resolves an OpenXML `.rels` target path relative to its owning part (e.g. `ppt/slides/slide1.xml` + `../media/image1.png`). */
  function resolveRelPath(basePart, target) {
    if (!target || /^(?:https?:|mailto:|#)/i.test(target)) return null;
    const cleanTarget = String(target).replaceAll('\\', '/');
    if (cleanTarget.startsWith('/')) return cleanTarget.slice(1);
    const dir = String(basePart || '').replaceAll('\\', '/').replace(/[^/]*$/, '');
    const stack = [];
    for (const seg of (dir + cleanTarget).split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') stack.pop();
      else stack.push(seg);
    }
    return stack.join('/');
  }

  function decodeText(bytes, encoding = 'utf-8') {
    try {
      return new TextDecoder(encoding).decode(bytes);
    } catch {
      return new TextDecoder('utf-8').decode(bytes);
    }
  }

  function decodeLatin1(bytes) {
    let out = '';
    for (let i = 0; i < bytes.length; i += 4096) {
      out += String.fromCharCode(...bytes.subarray(i, Math.min(bytes.length, i + 4096)));
    }
    return out;
  }

  function isZipMagic(bytes) {
    return bytes && bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
  }

  function isCfbMagic(bytes) {
    return bytes && bytes.length >= 512 &&
      bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0 &&
      bytes[4] === 0xa1 && bytes[5] === 0xb1 && bytes[6] === 0x1a && bytes[7] === 0xe1;
  }

  // ---------- OLE2 / Compound File Binary Format (CFBF) ----------
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;

  function openCfb(bytes) {
    if (!isCfbMagic(bytes)) throw new Error('Not a legacy Office compound file');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const sectorShift = view.getUint16(30, true);
    const miniSectorShift = view.getUint16(32, true);
    if (sectorShift < 7 || sectorShift > 16 || miniSectorShift < 4 || miniSectorShift > sectorShift) {
      throw new Error('Unsupported compound file sector geometry');
    }
    const sectorSize = 1 << sectorShift;
    const miniSectorSize = 1 << miniSectorShift;
    const dirStartSector = view.getUint32(48, true);
    const miniCutoff = view.getUint32(56, true) || 4096;
    const miniFatStart = view.getUint32(60, true);
    const difatStart = view.getUint32(68, true);
    const difatCount = view.getUint32(72, true);

    const maxSectors = Math.max(1, Math.floor((bytes.length - sectorSize) / sectorSize) + 2);
    const sectorOffset = (sec) => (sec + 1) * sectorSize;

    // Collect FAT sector numbers from header (109 inline DIFAT slots) + chained DIFAT sectors.
    const fatSectors = [];
    for (let i = 0; i < 109; i++) {
      const s = view.getUint32(76 + i * 4, true);
      if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
    }
    let difatSec = difatStart;
    const entriesPerSector = sectorSize / 4;
    for (let step = 0; step < difatCount && step < maxSectors && difatSec !== ENDOFCHAIN && difatSec !== FREESECT; step++) {
      const off = sectorOffset(difatSec);
      if (off + sectorSize > bytes.length) break;
      for (let i = 0; i < entriesPerSector - 1; i++) {
        const s = view.getUint32(off + i * 4, true);
        if (s !== FREESECT && s !== ENDOFCHAIN) fatSectors.push(s);
      }
      difatSec = view.getUint32(off + (entriesPerSector - 1) * 4, true);
    }

    // Build FAT table.
    const fat = [];
    for (const sec of fatSectors) {
      const off = sectorOffset(sec);
      if (off < 0 || off + sectorSize > bytes.length) continue;
      for (let i = 0; i < entriesPerSector; i++) fat.push(view.getUint32(off + i * 4, true));
    }

    function readChain(startSec: number, maxBytes?: number | null) {
      const chunks = [];
      let total = 0;
      let sec = startSec;
      const limit = Math.min(maxSectors, fat.length + 1);
      for (let steps = 0; steps < limit && sec !== ENDOFCHAIN && sec !== FREESECT && sec < fat.length; steps++) {
        const off = sectorOffset(sec);
        if (off < 0 || off >= bytes.length) break;
        const end = Math.min(bytes.length, off + sectorSize);
        const take = maxBytes != null ? Math.min(end - off, maxBytes - total) : end - off;
        if (take <= 0) break;
        chunks.push(bytes.subarray(off, off + take));
        total += take;
        if (maxBytes != null && total >= maxBytes) break;
        sec = fat[sec];
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) { out.set(c, at); at += c.length; }
      return out;
    }

    // Build MiniFAT.
    const miniFatRaw = miniFatStart !== ENDOFCHAIN && miniFatStart !== FREESECT ? readChain(miniFatStart) : new Uint8Array(0);
    const miniFatView = new DataView(miniFatRaw.buffer, miniFatRaw.byteOffset, miniFatRaw.byteLength);
    const miniFat = [];
    for (let i = 0; i + 4 <= miniFatRaw.length; i += 4) miniFat.push(miniFatView.getUint32(i, true));

    // Read Directory entries.
    const dirBytes = readChain(dirStartSector);
    const dirView = new DataView(dirBytes.buffer, dirBytes.byteOffset, dirBytes.byteLength);
    const entries = new Map();
    let rootEntry = null;
    for (let off = 0; off + 128 <= dirBytes.length; off += 128) {
      const nameLen = dirView.getUint16(off + 64, true);
      const type = dirBytes[off + 66];
      if (type === 0 || nameLen < 2 || nameLen > 64) continue;
      const nameBytes = dirBytes.subarray(off, off + nameLen - 2);
      const name = decodeText(nameBytes, 'utf-16le').replace(/\u0000+$/, '');
      const startSector = dirView.getUint32(off + 116, true);
      const sizeLow = dirView.getUint32(off + 120, true);
      const entry = { name, type, startSector, size: sizeLow };
      if (type === 5) rootEntry = entry;
      else if (type === 2) entries.set(name.toLowerCase(), entry);
    }

    const miniStream = rootEntry && rootEntry.size > 0
      ? readChain(rootEntry.startSector, rootEntry.size)
      : new Uint8Array(0);

    function readMiniChain(startSec, size) {
      const out = new Uint8Array(size);
      let at = 0;
      let sec = startSec;
      const limit = Math.max(1, miniFat.length + 1);
      for (let steps = 0; steps < limit && at < size && sec !== ENDOFCHAIN && sec !== FREESECT && sec < miniFat.length; steps++) {
        const off = sec * miniSectorSize;
        if (off >= miniStream.length) break;
        const take = Math.min(miniSectorSize, size - at, miniStream.length - off);
        out.set(miniStream.subarray(off, off + take), at);
        at += take;
        sec = miniFat[sec];
      }
      return out.subarray(0, at);
    }

    return {
      list: () => [...entries.values()].map((e) => e.name),
      stream(name) {
        const entry = entries.get(String(name || '').toLowerCase());
        if (!entry) return null;
        const size = Math.min(entry.size, MAX_DECOMPRESSED);
        if (size === 0) return new Uint8Array(0);
        return entry.size < miniCutoff && miniStream.length
          ? readMiniChain(entry.startSector, size)
          : readChain(entry.startSector, size);
      },
    };
  }

  // ---------- RTF fallback (for .doc files saved as RTF) ----------
  function parseRtf(bytes) {
    const src = decodeLatin1(bytes);
    const skipDest = new Set([
      'fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'object', 'header', 'footer',
      'headerl', 'headerr', 'headerf', 'footerl', 'footerr', 'footerf', 'listtable',
      'listoverridetable', 'revtbl', 'rsidtbl', 'mmathPr', 'themedata', 'colorschememapping',
      'latentstyles', 'datastore', 'xmlnstbl', 'generator',
    ]);
    let out = '';
    const stack = [];
    let skipping = false;
    let uc = 1;
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === '{') {
        stack.push({ skipping, uc });
        i++;
        if (src[i] === '\\' && src[i + 1] === '*') { skipping = true; i += 2; }
      } else if (ch === '}') {
        const prev = stack.pop();
        if (prev) { skipping = prev.skipping; uc = prev.uc; }
        i++;
      } else if (ch === '\\') {
        i++;
        if (i >= src.length) break;
        const next = src[i];
        if (next === '\\' || next === '{' || next === '}') {
          if (!skipping) out += next;
          i++;
        } else if (next === '~') {
          if (!skipping) out += ' ';
          i++;
        } else if (next === '-' || next === '_') {
          if (!skipping) out += '-';
          i++;
        } else if (next === '\n' || next === '\r') {
          if (!skipping) out += '\n';
          i++;
        } else if (next === "'") {
          const hex = src.slice(i + 1, i + 3);
          const code = parseInt(hex, 16);
          if (!skipping && Number.isFinite(code)) out += decodeText(new Uint8Array([code]), 'windows-1252');
          i += 3;
        } else if (/[a-z]/i.test(next)) {
          let word = '';
          while (i < src.length && /[a-z]/i.test(src[i])) word += src[i++];
          let sign = 1;
          if (src[i] === '-') { sign = -1; i++; }
          let numStr = '';
          while (i < src.length && /[0-9]/.test(src[i])) numStr += src[i++];
          const hasNum = numStr.length > 0;
          const num = hasNum ? sign * Number(numStr) : 0;
          if (src[i] === ' ') i++;
          if (skipDest.has(word)) { skipping = true; continue; }
          if (word === 'uc' && hasNum) { uc = Math.max(0, num); continue; }
          if (skipping) continue;
          if (word === 'par' || word === 'line') out += '\n';
          else if (word === 'tab') out += '\t';
          else if (word === 'emdash') out += '—';
          else if (word === 'endash') out += '–';
          else if (word === 'lquote') out += '‘';
          else if (word === 'rquote') out += '’';
          else if (word === 'ldblquote') out += '“';
          else if (word === 'rdblquote') out += '”';
          else if (word === 'bullet') out += '•';
          else if (word === 'u' && hasNum) {
            const cp = num < 0 ? num + 65536 : num;
            out += String.fromCharCode(cp);
            // Skip `uc` fallback characters.
            let skipped = 0;
            while (skipped < uc && i < src.length) {
              if (src[i] === '\\' && src[i + 1] === "'") { i += 4; skipped++; }
              else if (src[i] === '{' || src[i] === '}') break;
              else { i++; skipped++; }
            }
          }
        } else {
          i++;
        }
      } else if (ch === '\r' || ch === '\n') {
        i++;
      } else {
        if (!skipping) out += ch;
        i++;
      }
    }
    const blocks = [];
    for (const line of out.split('\n')) {
      if (blocks.length >= MAX_BLOCKS) break;
      const trimmed = line.trim();
      if (trimmed) blocks.push({ type: 'paragraph', text: trimmed });
    }
    return { format: 'rtf', blocks };
  }

  // ---------- Legacy Word (.doc) ----------
  function cleanDocText(raw) {
    // Strip Word field codes: \x13 <instruction> \x14 <display> \x15  -> keep <display>
    let stripped = '';
    let fieldDepth = 0;
    let inResult = [];
    for (let i = 0; i < raw.length; i++) {
      const code = raw.charCodeAt(i);
      if (code === 0x13) { fieldDepth++; inResult.push(false); }
      else if (code === 0x14) { if (inResult.length) inResult[inResult.length - 1] = true; }
      else if (code === 0x15) { if (fieldDepth > 0) { fieldDepth--; inResult.pop(); } }
      else if (fieldDepth === 0 || inResult[inResult.length - 1]) {
        stripped += raw[i];
      }
    }
    return stripped;
  }

  function docTextToBlocks(raw) {
    const cleaned = cleanDocText(raw);
    const blocks = [];
    let tableRows = [];
    let currentRow = [];
    let buf = '';

    const flushTable = () => {
      if (tableRows.length) {
        if (blocks.length < MAX_BLOCKS) blocks.push({ type: 'table', rows: tableRows });
        tableRows = [];
      }
    };
    const sanitize = (s) => s.replace(/[\u0000-\u0006\u0008\u000e-\u001f\uFFFC]/g, '').replace(/\u000b/g, '\n').trim();

    for (let i = 0; i < cleaned.length && blocks.length < MAX_BLOCKS; i++) {
      const code = cleaned.charCodeAt(i);
      if (code === 0x07) {
        // Cell mark; if buffer is empty and we already have cells, this second \x07 marks end-of-row.
        if (buf === '' && currentRow.length > 0) {
          tableRows.push(currentRow);
          currentRow = [];
        } else {
          currentRow.push(sanitize(buf));
          buf = '';
        }
      } else if (code === 0x0d || code === 0x0c) {
        if (currentRow.length > 0) {
          if (buf.trim()) currentRow.push(sanitize(buf));
          tableRows.push(currentRow);
          currentRow = [];
          buf = '';
        } else {
          flushTable();
          const text = sanitize(buf);
          if (text) blocks.push({ type: 'paragraph', text });
          buf = '';
        }
      } else {
        buf += cleaned[i];
      }
    }
    if (currentRow.length > 0) {
      if (buf.trim()) currentRow.push(sanitize(buf));
      tableRows.push(currentRow);
    } else if (buf.trim()) {
      flushTable();
      const text = sanitize(buf);
      if (text && blocks.length < MAX_BLOCKS) blocks.push({ type: 'paragraph', text });
    }
    flushTable();
    return blocks;
  }

  function parseDoc(bytes) {
    if (!bytes || !bytes.length) throw new Error('This Word document is empty');
    if (isZipMagic(bytes)) return { isZip: true };
    const head = decodeLatin1(bytes.subarray(0, Math.min(64, bytes.length))).trimStart();
    if (head.startsWith('{\\rtf')) return parseRtf(bytes);
    if (/^<(?:!doctype|html|head|body|table|p|div)\b/i.test(head)) {
      const text = decodeText(bytes, 'utf-8')
        .replace(/<(?:script|style)[^>]*>[\s\S]*?<\/(?:script|style)>/gi, '')
        .replace(/<\/(?:p|div|h[1-6]|li|tr|br)\s*>/gi, '\n')
        .replace(/<[^>]+>/g, ' ');
      const blocks = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, MAX_BLOCKS)
        .map((line) => ({ type: 'paragraph', text: line }));
      return { format: 'html', blocks };
    }

    const cfb = openCfb(bytes);
    const wordDoc = cfb.stream('WordDocument');
    if (!wordDoc || wordDoc.length < 32) throw new Error('This is not a readable Word (.doc) file');
    const view = new DataView(wordDoc.buffer, wordDoc.byteOffset, wordDoc.byteLength);
    const wIdent = view.getUint16(0, true);
    if (wIdent !== 0xa5ec && wIdent !== 0xa5dc) throw new Error('This is not a valid Word (.doc) file');
    const nFib = view.getUint16(2, true);
    const flags = view.getUint16(10, true);
    if (flags & 0x0100) throw new Error('This Word document is password-protected');

    const tableName = (flags & 0x0200) ? '1Table' : '0Table';
    const tableStream = cfb.stream(tableName) || cfb.stream(tableName === '1Table' ? '0Table' : '1Table');
    let rawText = '';

    // Word 97+ (nFib >= 193): read Piece Table (PlcPcd) via fcClx / lcbClx in FibRgFcLcb97 (offset 0x01A2).
    if (tableStream && wordDoc.length >= 0x01aa && nFib >= 193) {
      const fcClx = view.getUint32(0x01a2, true);
      const lcbClx = view.getUint32(0x01a6, true);
      if (lcbClx > 0 && fcClx + lcbClx <= tableStream.length) {
        const tv = new DataView(tableStream.buffer, tableStream.byteOffset, tableStream.byteLength);
        let p = fcClx;
        const clxEnd = fcClx + lcbClx;
        // Skip optional Prc records (clxt === 0x01).
        while (p < clxEnd && tableStream[p] === 0x01) {
          if (p + 3 > clxEnd) break;
          const cbGrpprl = tv.getUint16(p + 1, true);
          p += 3 + cbGrpprl;
        }
        if (p + 5 <= clxEnd && tableStream[p] === 0x02) {
          const lcbPcd = tv.getUint32(p + 1, true);
          const pcdBase = p + 5;
          if (lcbPcd >= 16 && pcdBase + lcbPcd <= clxEnd) {
            const pieceCount = Math.floor((lcbPcd - 4) / 12);
            const ccpText = view.getUint32(0x004c, true); // main document character count (excludes footnotes/headers if present)
            const cpBase = pcdBase;
            const descBase = pcdBase + (pieceCount + 1) * 4;
            let charsRead = 0;
            for (let i = 0; i < pieceCount; i++) {
              const cpStart = tv.getUint32(cpBase + i * 4, true);
              const cpEnd = tv.getUint32(cpBase + (i + 1) * 4, true);
              let count = cpEnd - cpStart;
              if (count <= 0) continue;
              if (ccpText > 0 && cpStart >= ccpText) break;
              if (ccpText > 0 && cpStart + count > ccpText) count = ccpText - cpStart;
              const fcRaw = tv.getUint32(descBase + i * 8 + 2, true);
              const compressed = Boolean(fcRaw & 0x40000000);
              const fc = compressed ? ((fcRaw & 0x3fffffff) >>> 1) : (fcRaw & 0x3fffffff);
              if (compressed) {
                if (fc < wordDoc.length) {
                  rawText += decodeText(wordDoc.subarray(fc, Math.min(wordDoc.length, fc + count)), 'windows-1252');
                }
              } else {
                if (fc < wordDoc.length) {
                  rawText += decodeText(wordDoc.subarray(fc, Math.min(wordDoc.length, fc + count * 2)), 'utf-16le');
                }
              }
              charsRead += count;
              if (charsRead > 2 * 1024 * 1024) break;
            }
          }
        }
      }
    }

    // Fallback for older Word 6/95 files (or missing piece table): fcMin..fcMac directly in WordDocument.
    if (!rawText && wordDoc.length >= 0x20) {
      const fcMin = view.getUint32(0x18, true);
      const fcMac = view.getUint32(0x1c, true);
      if (fcMac > fcMin && fcMac <= wordDoc.length) {
        rawText = decodeText(wordDoc.subarray(fcMin, Math.min(fcMac, fcMin + 2 * 1024 * 1024)), 'windows-1252');
      }
    }

    const blocks = docTextToBlocks(rawText);
    return { format: 'doc', blocks };
  }

  // ---------- Legacy Excel (.xls BIFF8 / BIFF5) ----------
  const XLS_ERRORS = { 0x00: '#NULL!', 0x07: '#DIV/0!', 0x0f: '#VALUE!', 0x17: '#REF!', 0x1d: '#NAME?', 0x24: '#NUM!', 0x2a: '#N/A' };

  function decodeRk(rk) {
    let val;
    if (rk & 0x02) {
      val = rk >> 2; // signed 30-bit integer
    } else {
      const buf = new ArrayBuffer(8);
      const dv = new DataView(buf);
      dv.setUint32(0, 0, true);
      dv.setUint32(4, rk & 0xfffffffc, true);
      val = dv.getFloat64(0, true);
    }
    if (rk & 0x01) val /= 100;
    return Number.isFinite(val) ? String(+val.toPrecision(12)) : '';
  }

  function formatNumber(val) {
    if (!Number.isFinite(val)) return '';
    return String(+val.toPrecision(12));
  }

  function readBiffString(bytes, offset, isShort = false, biff8 = true) {
    if (offset >= bytes.length) return { text: '', next: offset };
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let len, p;
    if (isShort) {
      len = bytes[offset];
      p = offset + 1;
    } else {
      if (offset + 2 > bytes.length) return { text: '', next: bytes.length };
      len = view.getUint16(offset, true);
      p = offset + 2;
    }
    if (!biff8) {
      const end = Math.min(bytes.length, p + len);
      return { text: decodeText(bytes.subarray(p, end), 'windows-1252'), next: end };
    }
    if (p >= bytes.length) return { text: '', next: p };
    const flags = bytes[p++];
    const isUtf16 = Boolean(flags & 0x01);
    const hasPhonetic = Boolean(flags & 0x04);
    const hasRich = Boolean(flags & 0x08);
    let richRuns = 0, phoneticBytes = 0;
    if (hasRich && p + 2 <= bytes.length) { richRuns = view.getUint16(p, true); p += 2; }
    if (hasPhonetic && p + 4 <= bytes.length) { phoneticBytes = view.getUint32(p, true); p += 4; }
    const byteLen = isUtf16 ? len * 2 : len;
    const end = Math.min(bytes.length, p + byteLen);
    const text = isUtf16 ? decodeText(bytes.subarray(p, end), 'utf-16le') : decodeText(bytes.subarray(p, end), 'windows-1252');
    return { text, next: Math.min(bytes.length, end + richRuns * 4 + phoneticBytes) };
  }

  /** Parses BIFF8 SST (0x00FC) across one or more CONTINUE (0x003C) records with proper boundary flag handling. */
  function parseSst(chunks) {
    if (!chunks.length || chunks[0].length < 8) return [];
    const firstView = new DataView(chunks[0].buffer, chunks[0].byteOffset, chunks[0].byteLength);
    const uniqueCount = Math.min(firstView.getUint32(4, true), 500000);
    let ci = 0, pos = 8;

    const advanceChunk = () => { ci++; pos = 0; return ci < chunks.length; };
    const ensureBytes = (n) => {
      while (ci < chunks.length && pos >= chunks[ci].length) advanceChunk();
      return ci < chunks.length && pos + n <= chunks[ci].length;
    };
    const readU8 = () => { if (!ensureBytes(1)) return 0; return chunks[ci][pos++]; };
    const readU16 = () => {
      if (!ensureBytes(2)) return 0;
      const v = chunks[ci][pos] | (chunks[ci][pos + 1] << 8);
      pos += 2;
      return v;
    };
    const readU32 = () => {
      if (!ensureBytes(4)) return 0;
      const dv = new DataView(chunks[ci].buffer, chunks[ci].byteOffset + pos, 4);
      pos += 4;
      return dv.getUint32(0, true);
    };
    const skipBytes = (count) => {
      let rem = count;
      while (rem > 0 && ci < chunks.length) {
        const avail = chunks[ci].length - pos;
        if (avail <= 0) { advanceChunk(); continue; }
        const step = Math.min(avail, rem);
        pos += step;
        rem -= step;
      }
    };

    const strings = [];
    for (let s = 0; s < uniqueCount && ci < chunks.length; s++) {
      if (!ensureBytes(3)) break;
      const charCount = readU16();
      const flags = readU8();
      let isUtf16 = Boolean(flags & 0x01);
      const hasPhonetic = Boolean(flags & 0x04);
      const hasRich = Boolean(flags & 0x08);
      const richRuns = hasRich ? readU16() : 0;
      const phoneticBytes = hasPhonetic ? readU32() : 0;

      let remaining = charCount;
      let text = '';
      while (remaining > 0 && ci < chunks.length) {
        if (pos >= chunks[ci].length) {
          if (!advanceChunk()) break;
          // At the start of a CONTINUE record mid-string, 1 byte carries the new compression flag!
          if (chunks[ci].length > 0) isUtf16 = Boolean(chunks[ci][pos++] & 0x01);
        }
        const availBytes = chunks[ci].length - pos;
        const availChars = isUtf16 ? Math.floor(availBytes / 2) : availBytes;
        const takeChars = Math.min(remaining, availChars);
        if (takeChars <= 0) { if (!advanceChunk()) break; continue; }
        const takeBytes = isUtf16 ? takeChars * 2 : takeChars;
        const slice = chunks[ci].subarray(pos, pos + takeBytes);
        text += isUtf16 ? decodeText(slice, 'utf-16le') : decodeText(slice, 'windows-1252');
        pos += takeBytes;
        remaining -= takeChars;
      }
      if (richRuns > 0) skipBytes(richRuns * 4);
      if (phoneticBytes > 0) skipBytes(phoneticBytes);
      strings.push(text);
    }
    return strings;
  }

  function parseHtmlOrXmlSpreadsheet(text) {
    const sheets = [];
    // Excel 2003 SpreadsheetML XML (<Worksheet ss:Name="..."><Table><Row><Cell><Data>...)
    if (/<Worksheet\b/i.test(text)) {
      const wsRe = /<Worksheet\b[^>]*?(?:ss:Name|Name)=["']([^"']*)["'][^>]*>([\s\S]*?)<\/Worksheet>/gi;
      let m;
      while ((m = wsRe.exec(text)) !== null) {
        const rows = [];
        const rowRe = /<Row\b[^>]*>([\s\S]*?)<\/Row>/gi;
        let rm;
        while ((rm = rowRe.exec(m[2])) !== null && rows.length < MAX_ROWS) {
          const cells = [];
          const cellRe = /<Cell\b[^>]*>([\s\S]*?)<\/Cell>/gi;
          let cm;
          while ((cm = cellRe.exec(rm[1])) !== null && cells.length < MAX_COLS) {
            const val = cm[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').trim();
            cells.push(val);
          }
          rows.push(cells);
        }
        sheets.push({ name: m[1] || `Sheet ${sheets.length + 1}`, rows });
      }
      if (sheets.length) return { format: 'xml-xls', sheets };
    }
    // HTML table saved with .xls extension
    const rows = [];
    const trRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let tm;
    while ((tm = trRe.exec(text)) !== null && rows.length < MAX_ROWS) {
      const cells = [];
      const tdRe = /<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi;
      let cm;
      while ((cm = tdRe.exec(tm[1])) !== null && cells.length < MAX_COLS) {
        cells.push(cm[1].replace(/<[^>]+>/g, '').replace(/&nbsp;/gi, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim());
      }
      if (cells.length) rows.push(cells);
    }
    if (rows.length) return { format: 'html-xls', sheets: [{ name: 'Sheet 1', rows }] };
    return null;
  }

  function parseXls(bytes) {
    if (!bytes || !bytes.length) throw new Error('This Excel workbook is empty');
    if (isZipMagic(bytes)) return { isZip: true };
    if (!isCfbMagic(bytes)) {
      const text = decodeText(bytes.subarray(0, Math.min(bytes.length, 2 * 1024 * 1024)), 'utf-8');
      const parsed = parseHtmlOrXmlSpreadsheet(text);
      if (parsed) return parsed;
      throw new Error('This is not a readable Excel (.xls) file');
    }

    const cfb = openCfb(bytes);
    const workbook = cfb.stream('Workbook') || cfb.stream('Book');
    if (!workbook || workbook.length < 8) throw new Error('This is not a readable Excel (.xls) workbook');
    const view = new DataView(workbook.buffer, workbook.byteOffset, workbook.byteLength);

    let biff8 = true;
    const sheetDefs = [];
    let shared = [];

    // Walk Workbook Globals substream.
    let p = 0;
    while (p + 4 <= workbook.length) {
      const recType = view.getUint16(p, true);
      const recLen = view.getUint16(p + 2, true);
      const bodyStart = p + 4;
      const bodyEnd = Math.min(workbook.length, bodyStart + recLen);
      p = bodyEnd;

      if (recType === 0x0809 && recLen >= 2) {
        // BOF: version 0x0600 = BIFF8, 0x0500 = BIFF5
        const version = view.getUint16(bodyStart, true);
        if (version < 0x0600) biff8 = false;
      } else if (recType === 0x002f) {
        throw new Error('This Excel workbook is password-protected');
      } else if (recType === 0x0085 && recLen >= 8) {
        // BOUNDSHEET
        const lbPlyPos = view.getUint32(bodyStart, true);
        const sheetType = workbook[bodyStart + 5]; // 0 = worksheet
        const { text: name } = readBiffString(workbook, bodyStart + 6, true, biff8);
        if (sheetType === 0) sheetDefs.push({ name: name || `Sheet ${sheetDefs.length + 1}`, offset: lbPlyPos });
      } else if (recType === 0x00fc) {
        // SST + any immediately following CONTINUE (0x003C) records
        const chunks = [workbook.subarray(bodyStart, bodyEnd)];
        while (p + 4 <= workbook.length && view.getUint16(p, true) === 0x003c) {
          const cLen = view.getUint16(p + 2, true);
          const cStart = p + 4;
          const cEnd = Math.min(workbook.length, cStart + cLen);
          chunks.push(workbook.subarray(cStart, cEnd));
          p = cEnd;
        }
        shared = parseSst(chunks);
      } else if (recType === 0x000a) {
        break; // EOF of Workbook Globals
      }
    }

    if (!sheetDefs.length) throw new Error('This workbook has no sheets');

    const sheets = sheetDefs.map((def) => {
      const grid = new Map(); // rowIdx -> sparse array
      let maxRow = -1;
      let sp = def.offset;
      let pendingFormulaCell = null;

      const setCell = (r, c, value) => {
        if (r < 0 || r >= MAX_ROWS || c < 0 || c >= MAX_COLS) return;
        let row = grid.get(r);
        if (!row) { row = []; grid.set(r, row); }
        row[c] = value;
        if (r > maxRow) maxRow = r;
      };

      while (sp + 4 <= workbook.length) {
        const recType = view.getUint16(sp, true);
        const recLen = view.getUint16(sp + 2, true);
        const sStart = sp + 4;
        const sEnd = Math.min(workbook.length, sStart + recLen);
        sp = sEnd;

        if (recType === 0x000a) break; // EOF
        if (recType === 0x0207 && pendingFormulaCell) {
          // STRING result for previous FORMULA record
          const { text } = readBiffString(workbook, sStart, false, biff8);
          setCell(pendingFormulaCell.r, pendingFormulaCell.c, text);
          pendingFormulaCell = null;
          continue;
        }
        pendingFormulaCell = null;

        if (recType === 0x00fd && recLen >= 10) {
          // LABELSST
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          const idx = view.getUint32(sStart + 6, true);
          setCell(r, c, shared[idx] ?? '');
        } else if ((recType === 0x0204 || recType === 0x00d6) && recLen >= 8) {
          // LABEL / RSTRING
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          const { text } = readBiffString(workbook, sStart + 6, false, biff8);
          setCell(r, c, text);
        } else if (recType === 0x0203 && recLen >= 14) {
          // NUMBER
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          setCell(r, c, formatNumber(view.getFloat64(sStart + 6, true)));
        } else if (recType === 0x027e && recLen >= 10) {
          // RK
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          setCell(r, c, decodeRk(view.getUint32(sStart + 6, true)));
        } else if (recType === 0x00bd && recLen >= 12) {
          // MULRK
          const r = view.getUint16(sStart, true);
          const colFirst = view.getUint16(sStart + 2, true);
          const colLast = view.getUint16(sEnd - 2, true);
          for (let c = colFirst; c <= colLast; c++) {
            const rkOff = sStart + 4 + (c - colFirst) * 6 + 2;
            if (rkOff + 4 > sEnd - 2) break;
            setCell(r, c, decodeRk(view.getUint32(rkOff, true)));
          }
        } else if (recType === 0x0205 && recLen >= 8) {
          // BOOLERR
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          const val = workbook[sStart + 6], isErr = workbook[sStart + 7];
          setCell(r, c, isErr ? (XLS_ERRORS[val] || '#ERR') : (val ? 'TRUE' : 'FALSE'));
        } else if (recType === 0x0006 && recLen >= 14) {
          // FORMULA cached result
          const r = view.getUint16(sStart, true), c = view.getUint16(sStart + 2, true);
          if (workbook[sStart + 12] === 0xff && workbook[sStart + 13] === 0xff) {
            const kind = workbook[sStart + 6];
            if (kind === 0) pendingFormulaCell = { r, c };
            else if (kind === 1) setCell(r, c, workbook[sStart + 8] ? 'TRUE' : 'FALSE');
            else if (kind === 2) setCell(r, c, XLS_ERRORS[workbook[sStart + 8]] || '#ERR');
            else if (kind === 3) setCell(r, c, '');
          } else {
            setCell(r, c, formatNumber(view.getFloat64(sStart + 6, true)));
          }
        }
      }

      const rows = [];
      for (let r = 0; r <= maxRow; r++) {
        const sparse = grid.get(r);
        rows.push(sparse ? Array.from(sparse, (v) => v ?? '') : []);
      }
      return { name: def.name, rows };
    });

    return { format: 'xls', sheets };
  }

  // ---------- Snappy + Apple iWork (.pages, .numbers, .key) ----------
  function readVarint(bytes, state) {
    let result = 0;
    let shift = 0;
    while (state.pos < bytes.length && shift < 35) {
      const b = bytes[state.pos++];
      result += (b & 0x7f) * (2 ** shift);
      if (!(b & 0x80)) return result;
      shift += 7;
    }
    return result;
  }

  /** Standard Snappy block decompressor (used inside Apple iWork .iwa streams). */
  function uncompressSnappy(src, limit = MAX_DECOMPRESSED) {
    const state = { pos: 0 };
    const uncompressedLen = readVarint(src, state);
    if (!Number.isFinite(uncompressedLen) || uncompressedLen < 0 || uncompressedLen > limit) {
      throw new Error('Snappy block exceeds preview limit');
    }
    const out = new Uint8Array(uncompressedLen);
    let dp = 0;
    while (state.pos < src.length && dp < uncompressedLen) {
      const tag = src[state.pos++];
      const type = tag & 0x03;
      if (type === 0) {
        // Literal
        let len = (tag >>> 2) + 1;
        if (len > 60) {
          const extraBytes = len - 60;
          if (state.pos + extraBytes > src.length) break;
          len = 0;
          for (let i = 0; i < extraBytes; i++) len |= src[state.pos++] << (i * 8);
          len += 1;
        }
        const take = Math.min(len, src.length - state.pos, uncompressedLen - dp);
        out.set(src.subarray(state.pos, state.pos + take), dp);
        state.pos += take;
        dp += take;
      } else {
        // Copy with 1-, 2-, or 4-byte offset
        let len = 0, offset = 0;
        if (type === 1) {
          len = ((tag >>> 2) & 0x07) + 4;
          if (state.pos >= src.length) break;
          offset = ((tag & 0xe0) << 3) | src[state.pos++];
        } else if (type === 2) {
          len = (tag >>> 2) + 1;
          if (state.pos + 2 > src.length) break;
          offset = src[state.pos] | (src[state.pos + 1] << 8);
          state.pos += 2;
        } else {
          len = (tag >>> 2) + 1;
          if (state.pos + 4 > src.length) break;
          offset = (src[state.pos] | (src[state.pos + 1] << 8) | (src[state.pos + 2] << 16) | (src[state.pos + 3] << 24)) >>> 0;
          state.pos += 4;
        }
        if (offset <= 0 || offset > dp) break;
        for (let i = 0; i < len && dp < uncompressedLen; i++) {
          out[dp] = out[dp - offset];
          dp++;
        }
      }
    }
    return out.subarray(0, dp);
  }

  /** Decompresses an Apple iWork `.iwa` Snappy-framed file into raw protobuf archive bytes. */
  function decompressIwa(bytes, limit = MAX_DECOMPRESSED) {
    const chunks = [];
    let total = 0;
    let p = 0;
    while (p + 4 <= bytes.length) {
      const chunkType = bytes[p];
      const chunkLen = bytes[p + 1] | (bytes[p + 2] << 8) | (bytes[p + 3] << 16);
      p += 4;
      if (chunkLen <= 0 || p + chunkLen > bytes.length) break;
      const payload = bytes.subarray(p, p + chunkLen);
      p += chunkLen;
      if (chunkType === 0x00) {
        const dec = uncompressSnappy(payload, limit - total);
        chunks.push(dec);
        total += dec.length;
      } else if (chunkType === 0x01) {
        // Uncompressed chunk (if ever used)
        chunks.push(payload);
        total += payload.length;
      }
      if (total > limit) break;
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }

  /** Minimal protobuf wire walker returning fields as `{ field, wire, value }`. */
  function readProtoFields(bytes, start = 0, end = bytes.length) {
    const fields = [];
    const state = { pos: start };
    while (state.pos < end) {
      const tag = readVarint(bytes, state);
      const field = Math.floor(tag / 8);
      const wire = tag & 0x07;
      if (field <= 0) break;
      if (wire === 0) {
        fields.push({ field, wire, value: readVarint(bytes, state) });
      } else if (wire === 1) {
        if (state.pos + 8 > end) break;
        fields.push({ field, wire, value: bytes.subarray(state.pos, state.pos + 8) });
        state.pos += 8;
      } else if (wire === 2) {
        const len = readVarint(bytes, state);
        if (len < 0 || state.pos + len > end) break;
        fields.push({ field, wire, value: bytes.subarray(state.pos, state.pos + len) });
        state.pos += len;
      } else if (wire === 5) {
        if (state.pos + 4 > end) break;
        fields.push({ field, wire, value: bytes.subarray(state.pos, state.pos + 4) });
        state.pos += 4;
      } else {
        break;
      }
    }
    return fields;
  }

  /** Extracts readable paragraphs and Numbers string-table entries from a decompressed `.iwa` stream. */
  function extractIwaContent(raw) {
    const paragraphs = [];
    const tableStrings = [];
    const state = { pos: 0 };
    while (state.pos < raw.length && paragraphs.length < MAX_BLOCKS) {
      const headerLen = readVarint(raw, state);
      if (headerLen <= 0 || state.pos + headerLen > raw.length) break;
      const headerEnd = state.pos + headerLen;
      const archiveFields = readProtoFields(raw, state.pos, headerEnd);
      state.pos = headerEnd;

      const msgInfos = [];
      for (const f of archiveFields) {
        if (f.field === 2 && f.wire === 2) {
          const info = readProtoFields(f.value);
          let type = 0, length = 0;
          for (const mf of info) {
            if (mf.field === 1 && mf.wire === 0) type = mf.value;
            else if (mf.field === 3 && mf.wire === 0) length = mf.value;
          }
          msgInfos.push({ type, length });
        }
      }

      for (const mi of msgInfos) {
        if (mi.length < 0 || state.pos + mi.length > raw.length) { state.pos = raw.length; break; }
        const msgSlice = raw.subarray(state.pos, state.pos + mi.length);
        state.pos += mi.length;

        // TSWP.StorageArchive (type 2001): field 3 holds UTF-8 paragraph text.
        if (mi.type === 2001) {
          for (const f of readProtoFields(msgSlice)) {
            if (f.field === 3 && f.wire === 2) {
              const text = decodeText(f.value, 'utf-8');
              for (const line of text.split(/[\r\n\u2028\u2029]+/)) {
                const clean = line.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\uFFFC]/g, '').trim();
                if (clean && paragraphs.length < MAX_BLOCKS) paragraphs.push(clean);
              }
            }
          }
        } else if (mi.type === 6005) {
          // TST.TableDataList (type 6005): field 3 repeated ListEntry -> field 3 = string value
          for (const f of readProtoFields(msgSlice)) {
            if (f.field === 3 && f.wire === 2) {
              for (const ef of readProtoFields(f.value)) {
                if (ef.field === 3 && ef.wire === 2) {
                  const s = decodeText(ef.value, 'utf-8').replace(/[\u0000-\u001f]/g, '').trim();
                  if (s && tableStrings.length < MAX_ROWS * MAX_COLS) tableStrings.push(s);
                }
              }
            }
          }
        }
      }
    }
    return { paragraphs, tableStrings };
  }

  /** Extracts text from legacy iWork '09 XML (`index.xml` / `index.apxl`). */
  function extractLegacyIworkXml(xmlText) {
    const paragraphs = [];
    const seen = new Set();
    // Pages / Keynote '09 text paragraphs live inside <sf:p> or <sf:text-body>.
    const re = /<sf:p\b[^>]*>([\s\S]*?)<\/sf:p>/gi;
    let m;
    while ((m = re.exec(xmlText)) !== null && paragraphs.length < MAX_BLOCKS) {
      const clean = m[1].replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
      if (clean && !seen.has(clean)) { seen.add(clean); paragraphs.push(clean); }
    }
    return paragraphs;
  }

  /**
   * Inspects an Apple iWork ZIP archive (`.pages`, `.numbers`, `.key`) for:
   *  - embedded QuickLook PDF (`QuickLook/Preview.pdf`)
   *  - embedded preview image (`preview.jpg` / `preview-web.jpg` / `QuickLook/Thumbnail.jpg`)
   *  - native text/slides from `Index/*.iwa` (Snappy + Protobuf) or legacy `index.xml` / `index.apxl`.
   */
  async function parseIworkZip(zip, ext = 'pages') {
    const names = typeof zip.names === 'function' ? zip.names() : [];
    const findCI = (re) => names.find((n) => re.test(n)) || null;

    const pdfPart = findCI(/(?:^|\/)quicklook\/preview\.pdf$/i) || findCI(/(?:^|\/)preview\.pdf$/i);
    const imagePart =
      findCI(/(?:^|\/)preview\.jpe?g$/i) ||
      findCI(/(?:^|\/)preview\.png$/i) ||
      findCI(/(?:^|\/)preview-web\.jpe?g$/i) ||
      findCI(/(?:^|\/)quicklook\/thumbnail\.jpe?g$/i) ||
      findCI(/(?:^|\/)quicklook\/thumbnail\.png$/i);

    const paragraphs = [];
    const tableStrings = [];
    const slides = [];

    // Legacy iWork '09 XML
    const legacyXml = findCI(/(?:^|\/)index\.(?:xml|apxl)$/i);
    if (legacyXml) {
      try {
        const text = await zip.text(legacyXml);
        if (text) paragraphs.push(...extractLegacyIworkXml(text));
      } catch { /* ignore malformed legacy xml */ }
    }

    // Modern iWork '13+ IWA streams
    const iwaFiles = names.filter((n) => /\.iwa$/i.test(n));
    const slideIwas = iwaFiles.filter((n) => /(?:^|\/)index\/slide[^/]*\.iwa$/i.test(n)).sort();
    const docIwas = iwaFiles
      .filter((n) => !/(?:^|\/)index\/slide[^/]*\.iwa$/i.test(n))
      .sort((a, b) => {
        const score = (s) => (/document\.iwa$/i.test(s) ? 0 : /tables\/data/i.test(s) ? 1 : 2);
        return score(a) - score(b) || a.localeCompare(b);
      });

    if (ext === 'key' && slideIwas.length) {
      for (const part of slideIwas.slice(0, 60)) {
        try {
          const raw = await zip.bytes(part);
          if (!raw || raw.length > 4 * 1024 * 1024) continue;
          const content = extractIwaContent(decompressIwa(raw));
          if (content.paragraphs.length) slides.push({ paragraphs: content.paragraphs });
        } catch { /* skip unreadable slide */ }
      }
    }

    for (const part of docIwas.slice(0, 24)) {
      if (paragraphs.length >= MAX_BLOCKS && tableStrings.length >= MAX_ROWS * 4) break;
      try {
        const raw = await zip.bytes(part);
        if (!raw || raw.length > 4 * 1024 * 1024) continue;
        const content = extractIwaContent(decompressIwa(raw));
        for (const p of content.paragraphs) if (paragraphs.length < MAX_BLOCKS) paragraphs.push(p);
        for (const s of content.tableStrings) if (tableStrings.length < MAX_ROWS * MAX_COLS) tableStrings.push(s);
      } catch { /* skip metadata/non-text IWA */ }
    }

    return { format: ext, pdfPart, imagePart, paragraphs, tableStrings, slides };
  }

  // ---------- PowerPoint (.pptx) XML & Layer Stack Parser ----------
  const DEFAULT_SLIDE_CX = 12192000; // 13.333 in (16:9 widescreen)
  const DEFAULT_SLIDE_CY = 6858000;  // 7.5 in
  const EMU_PER_INCH = 914400;

  const PPTX_SCHEME_COLORS = {
    dk1: '#1e2430',
    tx1: '#1e2430',
    lt1: '#ffffff',
    bg1: '#ffffff',
    dk2: '#334155',
    tx2: '#334155',
    lt2: '#f1f5f9',
    bg2: '#f1f5f9',
    accent1: '#3b82f6',
    accent2: '#ef4444',
    accent3: '#10b981',
    accent4: '#8b5cf6',
    accent5: '#06b6d4',
    accent6: '#f59e0b',
    hlink: '#2563eb',
    folHlink: '#7c3aed',
  };

  function decodeXmlEntities(str) {
    if (!str || !str.includes('&')) return str || '';
    return str.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z]+));/gi, (m, hex, dec, named) => {
      if (hex) { const cp = parseInt(hex, 16); return Number.isFinite(cp) ? String.fromCodePoint(cp) : m; }
      if (dec) { const cp = parseInt(dec, 10); return Number.isFinite(cp) ? String.fromCodePoint(cp) : m; }
      switch (named) {
        case 'amp': return '&';
        case 'lt': return '<';
        case 'gt': return '>';
        case 'quot': return '"';
        case 'apos': return "'";
        default: return m;
      }
    });
  }

  function makeXmlNode(tag, attrs, localAttrs) {
    const colon = tag.indexOf(':');
    const localName = colon >= 0 ? tag.slice(colon + 1) : tag;
    return {
      tag,
      localName,
      attrs,
      localAttrs,
      children: [],
      textChunks: [],
      attr(name) {
        if (Object.prototype.hasOwnProperty.call(attrs, name)) return attrs[name];
        if (Object.prototype.hasOwnProperty.call(localAttrs, name)) return localAttrs[name];
        return null;
      },
      kids(local) {
        return local ? this.children.filter((c) => c.localName === local) : this.children;
      },
      first(local) {
        return this.children.find((c) => c.localName === local) || null;
      },
      descendants(local) {
        const out = [];
        const walk = (n) => {
          for (const c of n.children) {
            if (!local || c.localName === local) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      firstDescendant(local) {
        const walk = (n) => {
          for (const c of n.children) {
            if (c.localName === local) return c;
            const hit = walk(c);
            if (hit) return hit;
          }
          return null;
        };
        return walk(this);
      },
      textContent() {
        let out = '';
        const walk = (n) => {
          for (const part of n.textChunks) {
            if (typeof part === 'string') out += part;
            else walk(part);
          }
        };
        walk(this);
        return out;
      },
    };
  }

  /** Lightweight, zero-dependency XML tree parser that runs identically in Node and browsers. */
  function parseXmlTree(source) {
    const src = String(source || '').replace(/^\uFEFF/, '');
    const root = makeXmlNode('#document', {}, {});
    const stack = [root];
    let i = 0;
    const len = src.length;

    while (i < len) {
      const lt = src.indexOf('<', i);
      if (lt < 0) {
        if (i < len) stack[stack.length - 1].textChunks.push(decodeXmlEntities(src.slice(i)));
        break;
      }
      if (lt > i) {
        stack[stack.length - 1].textChunks.push(decodeXmlEntities(src.slice(i, lt)));
      }
      if (src.startsWith('<!--', lt)) {
        const end = src.indexOf('-->', lt + 4);
        i = end < 0 ? len : end + 3;
      } else if (src.startsWith('<![CDATA[', lt)) {
        const end = src.indexOf(']]>', lt + 9);
        const body = end < 0 ? src.slice(lt + 9) : src.slice(lt + 9, end);
        stack[stack.length - 1].textChunks.push(body);
        i = end < 0 ? len : end + 3;
      } else if (src.startsWith('<?', lt)) {
        const end = src.indexOf('?>', lt + 2);
        i = end < 0 ? len : end + 2;
      } else if (src.startsWith('<!', lt)) {
        const end = src.indexOf('>', lt + 2);
        i = end < 0 ? len : end + 1;
      } else if (src[lt + 1] === '/') {
        const gt = src.indexOf('>', lt + 2);
        const closeTag = (gt < 0 ? src.slice(lt + 2) : src.slice(lt + 2, gt)).trim();
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].tag === closeTag || stack[s].localName === closeTag) {
            stack.length = s;
            break;
          }
        }
        i = gt < 0 ? len : gt + 1;
      } else {
        let p = lt + 1;
        while (p < len && !/[\s/>]/.test(src[p])) p++;
        const tag = src.slice(lt + 1, p);
        if (!tag) { i = lt + 1; continue; }
        const attrs = {};
        const localAttrs = {};
        let selfClosing = false;
        while (p < len) {
          while (p < len && /\s/.test(src[p])) p++;
          if (p >= len) break;
          if (src[p] === '/') {
            selfClosing = true;
            p++;
            if (src[p] === '>') p++;
            break;
          }
          if (src[p] === '>') { p++; break; }
          const nameStart = p;
          while (p < len && !/[\s=/>]/.test(src[p])) p++;
          const attrName = src.slice(nameStart, p);
          while (p < len && /\s/.test(src[p])) p++;
          let attrVal = '';
          if (src[p] === '=') {
            p++;
            while (p < len && /\s/.test(src[p])) p++;
            const quote = src[p];
            if (quote === '"' || quote === "'") {
              p++;
              const valStart = p;
              const endQ = src.indexOf(quote, p);
              attrVal = decodeXmlEntities(endQ < 0 ? src.slice(valStart) : src.slice(valStart, endQ));
              p = endQ < 0 ? len : endQ + 1;
            } else {
              const valStart = p;
              while (p < len && !/[\s/>]/.test(src[p])) p++;
              attrVal = decodeXmlEntities(src.slice(valStart, p));
            }
          }
          if (attrName) {
            attrs[attrName] = attrVal;
            const cIdx = attrName.indexOf(':');
            const localAttr = cIdx >= 0 ? attrName.slice(cIdx + 1) : attrName;
            if (!Object.prototype.hasOwnProperty.call(localAttrs, localAttr)) localAttrs[localAttr] = attrVal;
          }
        }
        const node = makeXmlNode(tag, attrs, localAttrs);
        const parent = stack[stack.length - 1];
        parent.children.push(node);
        parent.textChunks.push(node);
        if (!selfClosing) stack.push(node);
        i = p;
      }
    }
    return root;
  }

  function hexToRgba(hex, alpha = 1) {
    const clean = String(hex || '').replace(/^#/, '');
    if (!/^[0-9a-f]{6}$/i.test(clean)) return null;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (alpha >= 0.999) return `#${clean.toLowerCase()}`;
    return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, Number(alpha.toFixed(3))))})`;
  }

  function parseDrawingColor(container) {
    if (!container) return null;
    const srgb = container.first('srgbClr');
    const scheme = !srgb ? container.first('schemeClr') : null;
    const clrNode = srgb || scheme;
    if (!clrNode) return null;
    let baseHex = null;
    if (srgb) {
      const val = srgb.attr('val') || '';
      if (/^[0-9a-f]{6}$/i.test(val)) baseHex = `#${val.toLowerCase()}`;
    } else if (scheme) {
      const key = scheme.attr('val') || '';
      baseHex = PPTX_SCHEME_COLORS[key] || null;
    }
    if (!baseHex) return null;
    const alphaNode = clrNode.first('alpha');
    const alphaRaw = alphaNode ? Number(alphaNode.attr('val')) : NaN;
    const opacity = Number.isFinite(alphaRaw) ? Math.max(0, Math.min(1, alphaRaw / 100000)) : 1;
    return { hex: baseHex, opacity, css: hexToRgba(baseHex, opacity) };
  }

  function parseDrawingFill(spPr) {
    if (!spPr) return { fill: null, fillOpacity: 1, explicitNoFill: false };
    if (spPr.first('noFill')) return { fill: null, fillOpacity: 0, explicitNoFill: true };
    const solid = spPr.first('solidFill');
    if (solid) {
      const c = parseDrawingColor(solid);
      if (c) return { fill: c.css, fillOpacity: c.opacity, explicitNoFill: false };
    }
    const grad = spPr.first('gradFill');
    if (grad) {
      const gsLst = grad.first('gsLst');
      const stops = (gsLst ? gsLst.kids('gs') : []).map((gs) => {
        const pos = Math.max(0, Math.min(100, (Number(gs.attr('pos')) || 0) / 1000));
        const c = parseDrawingColor(gs);
        return c ? `${c.css} ${pos.toFixed(0)}%` : null;
      }).filter(Boolean);
      if (stops.length >= 2) {
        const lin = grad.first('lin');
        const angRaw = lin ? Number(lin.attr('ang')) : 0;
        const deg = Number.isFinite(angRaw) ? Math.round((angRaw / 60000 + 90) % 360) : 135;
        return { fill: `linear-gradient(${deg}deg, ${stops.join(', ')})`, fillOpacity: 1, explicitNoFill: false };
      }
    }
    return { fill: null, fillOpacity: 1, explicitNoFill: false };
  }

  function parseDrawingStroke(spPr) {
    const ln = spPr?.first('ln');
    if (!ln || ln.first('noFill')) return { stroke: null, strokeWidthPx: 0 };
    const solid = ln.first('solidFill');
    const c = parseDrawingColor(solid);
    if (!c) return { stroke: null, strokeWidthPx: 0 };
    const wEmu = Number(ln.attr('w')) || 12700;
    return { stroke: c.css, strokeWidthPx: Math.max(1, Math.min(6, Math.round(wEmu / 12700))) };
  }

  function parseXfrmRect(xfrm) {
    if (!xfrm) return null;
    const off = xfrm.first('off');
    const ext = xfrm.first('ext');
    const x = Number(off?.attr('x'));
    const y = Number(off?.attr('y'));
    const cx = Number(ext?.attr('cx'));
    const cy = Number(ext?.attr('cy'));
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
    const rotRaw = Number(xfrm.attr('rot'));
    const rotation = Number.isFinite(rotRaw) ? Math.round((rotRaw / 60000) * 10) / 10 : 0;
    const chOff = xfrm.first('chOff');
    const chExt = xfrm.first('chExt');
    const ch = chOff && chExt ? {
      x: Number(chOff.attr('x')) || 0,
      y: Number(chOff.attr('y')) || 0,
      cx: Number(chExt.attr('cx')) || 0,
      cy: Number(chExt.attr('cy')) || 0,
    } : null;
    return { x, y, cx, cy, rotation, ch };
  }

  function roundPct(n) {
    return Math.round(n * 100) / 100;
  }

  function emuRectToBounds(rect, slideCx, slideCy) {
    if (!rect || slideCx <= 0 || slideCy <= 0) {
      return { x: 0, y: 0, w: 0, h: 0, emu: null, hasExplicitBounds: false };
    }
    const x = roundPct((rect.x / slideCx) * 100);
    const y = roundPct((rect.y / slideCy) * 100);
    const w = roundPct(Math.max(0.5, (rect.cx / slideCx) * 100));
    const h = roundPct(Math.max(0.5, (rect.cy / slideCy) * 100));
    return {
      x,
      y,
      w,
      h,
      emu: {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        cx: Math.round(rect.cx),
        cy: Math.round(rect.cy),
      },
      hasExplicitBounds: true,
    };
  }

  function parsePptxParagraphNode(pNode) {
    const pPr = pNode.first('pPr');
    const level = Number(pPr?.attr('lvl')) || 0;
    const align = pPr?.attr('algn') || '';
    const hasBullet = Boolean(pPr && !pPr.first('buNone') && (pPr.first('buChar') || pPr.first('buAutoNum') || level > 0));
    const runs = [];
    for (const child of pNode.children) {
      if (child.localName === 'r') {
        const text = child.first('t')?.textContent() || '';
        if (!text) continue;
        const rPr = child.first('rPr');
        const bold = rPr?.attr('b') === '1';
        const italic = rPr?.attr('i') === '1';
        const uVal = rPr?.attr('u');
        const underline = Boolean(uVal && uVal !== 'none');
        const szAttr = Number(rPr?.attr('sz'));
        const sizePt = Number.isFinite(szAttr) && szAttr > 0 ? szAttr / 100 : 0;
        const colorInfo = parseDrawingColor(rPr?.first('solidFill'));
        runs.push({ text, bold, italic, underline, sizePt, color: colorInfo?.css || '' });
      } else if (child.localName === 'br') {
        runs.push({ text: '\n' });
      } else if (child.localName === 'fld') {
        const text = child.first('t')?.textContent() || '';
        if (text) runs.push({ text });
      }
    }
    const plain = runs.map((r) => r.text).join('').trim();
    return plain ? { level, align, bullet: hasBullet, runs } : null;
  }

  function compactTextSnippet(text, maxLen = 48) {
    const firstLine = String(text || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean) || '';
    const clean = firstLine.replace(/\s+/g, ' ').trim();
    if (!clean) return '';
    return clean.length > maxLen ? `${clean.slice(0, maxLen - 1).trimEnd()}…` : clean;
  }

  function formatLayerDisplayName(rawName, fallbackLabel, textPreview) {
    const base = String(rawName || '').trim() || fallbackLabel;
    const snippet = compactTextSnippet(textPreview, 34);
    if (!snippet) return base;
    if (base.toLowerCase().includes(snippet.toLowerCase().slice(0, Math.min(14, snippet.length)))) return base;
    return `${base} — ${snippet}`;
  }

  function boundsOverlap(a, b, epsilon = 0.05) {
    if (!a || !b) return false;
    return a.x + epsilon < b.x + b.w &&
      a.x + a.w > b.x + epsilon &&
      a.y + epsilon < b.y + b.h &&
      a.y + a.h > b.y + epsilon;
  }

  function pointInBounds(bounds, xPct, yPct) {
    if (!bounds) return false;
    return xPct >= bounds.x && xPct <= bounds.x + bounds.w && yPct >= bounds.y && yPct <= bounds.y + bounds.h;
  }

  /** Annotates each layer with `coveredBy` (higher-zIndex overlapping non-group layerIds) and `isCovered`. */
  function annotateLayerCoverage(layers) {
    for (let i = 0; i < layers.length; i++) {
      const layer = layers[i];
      const coveredBy = [];
      if (layer.kind !== 'group') {
        for (let j = i + 1; j < layers.length; j++) {
          const upper = layers[j];
          if (upper.kind === 'group') continue;
          if (boundsOverlap(layer.bounds, upper.bounds)) coveredBy.push(upper.layerId);
        }
      }
      layer.coveredBy = coveredBy;
      layer.isCovered = coveredBy.length > 0;
    }
    return layers;
  }

  /**
   * Parses a PowerPoint slide XML into exact stacking-order layers (`zIndex` 0 = backmost .. N-1 = frontmost),
   * nested `p:grpSp` groups with composed child transforms, legacy `items`, and speaker `notes`.
   */
  function parsePptxSlide(slideXml: string, options: Record<string, any> = {}) {
    const slideCx = Number(options.slideWidthEmu) > 0 ? Number(options.slideWidthEmu) : DEFAULT_SLIDE_CX;
    const slideCy = Number(options.slideHeightEmu) > 0 ? Number(options.slideHeightEmu) : DEFAULT_SLIDE_CY;
    const slideIndex = Number.isInteger(options.slideIndex) ? options.slideIndex : 0;
    const mediaUrls = options.mediaUrls instanceof Map ? options.mediaUrls : null;
    const rels = options.rels instanceof Map ? options.rels : null;
    const notesXml = options.notesXml || null;

    const doc = parseXmlTree(slideXml);
    const sld = doc.firstDescendant('sld') || doc;
    const cSld = sld.first('cSld') || doc.firstDescendant('cSld');
    const bgPr = cSld?.first('bg')?.first('bgPr') || null;
    const bgFill = parseDrawingFill(bgPr);
    const spTree = cSld?.first('spTree') || doc.firstDescendant('spTree');

    const layers = [];
    const items = [];
    const kindCounts = { text: 0, shape: 0, image: 0, table: 0, group: 0 };

    const identityTransform = {
      mapRect(rect) { return rect ? { x: rect.x, y: rect.y, cx: rect.cx, cy: rect.cy } : null; },
    };

    const nextLayerId = (shapeId) => {
      const idx = layers.length;
      const suffix = shapeId ? `-id${String(shapeId).replace(/[^a-z0-9_-]/gi, '')}` : '';
      return `s${slideIndex}-l${idx}${suffix}`;
    };

    const walkChildren = (container, transform, parentGroupId, depth) => {
      const emittedIds = [];
      if (!container) return emittedIds;
      for (const node of container.children) {
        const tag = node.localName;
        if (tag === 'sp') {
          const nvSpPr = node.first('nvSpPr');
          const cNvPr = nvSpPr?.first('cNvPr');
          const cNvSpPr = nvSpPr?.first('cNvSpPr');
          const ph = nvSpPr?.first('nvPr')?.first('ph');
          const phType = ph?.attr('type') || '';
          const shapeId = cNvPr?.attr('id') || '';
          const rawName = (cNvPr?.attr('name') || '').trim();
          const isTextBox = cNvSpPr?.attr('txBox') === '1' || cNvSpPr?.attr('txBox') === 'true';

          const txBody = node.first('txBody');
          const paragraphs = txBody ? txBody.kids('p').map(parsePptxParagraphNode).filter(Boolean) : [];
          const fullText = paragraphs.map((p) => p.runs.map((r) => r.text).join('')).join('\n').trim();
          const textPreview = compactTextSnippet(fullText, 48);

          // Skip pure slide-chrome placeholders (slide number / date / footer) unless they hold custom text
          if ((phType === 'sldNum' || phType === 'dt' || phType === 'ftr') && !fullText) continue;

          const spPr = node.first('spPr');
          const rawRect = parseXfrmRect(spPr?.first('xfrm'));
          const mappedRect = rawRect ? transform.mapRect(rawRect) : null;
          const bounds = emuRectToBounds(mappedRect, slideCx, slideCy);
          const prstGeom = spPr?.first('prstGeom')?.attr('prst') || '';
          const fillInfo = parseDrawingFill(spPr);
          const strokeInfo = parseDrawingStroke(spPr);

          const isTextPlaceholder = /^(?:title|ctrTitle|subTitle|body|obj)$/i.test(phType);
          const hasShapeVisual = Boolean(fillInfo.fill || strokeInfo.stroke || (prstGeom && prstGeom !== 'rect'));
          let kind;
          if (isTextBox || isTextPlaceholder) {
            kind = 'text';
          } else if (hasShapeVisual) {
            kind = 'shape';
          } else if (paragraphs.length) {
            kind = 'text';
          } else {
            // Skip completely empty invisible structural placeholders with neither text nor fill/stroke/bounds
            if (!bounds.hasExplicitBounds) continue;
            kind = 'shape';
          }

          const role = /^(?:title|ctrTitle)$/i.test(phType)
            ? 'title'
            : /^subTitle$/i.test(phType)
              ? 'subtitle'
              : kind === 'text'
                ? 'body'
                : null;

          kindCounts[kind]++;
          const fallbackLabel = kind === 'text'
            ? (role === 'title' ? `Title ${kindCounts[kind]}` : role === 'subtitle' ? `Subtitle ${kindCounts[kind]}` : `Text Box ${kindCounts[kind]}`)
            : `Shape ${kindCounts[kind]}`;

          const layerId = nextLayerId(shapeId);
          const zIndex = layers.length;
          const layer = {
            layerId,
            shapeId,
            kind,
            name: formatLayerDisplayName(rawName, fallbackLabel, textPreview),
            rawName: rawName || fallbackLabel,
            zIndex,
            parentGroupId,
            depth,
            childIds: [],
            bounds,
            rotation: rawRect?.rotation || 0,
            style: {
              fill: fillInfo.fill,
              fillOpacity: fillInfo.fillOpacity,
              stroke: strokeInfo.stroke,
              strokeWidthPx: strokeInfo.strokeWidthPx,
              shapePreset: prstGeom || 'rect',
            },
            role,
            paragraphs,
            text: fullText,
            textPreview,
          };
          layers.push(layer);
          emittedIds.push(layerId);
          if (paragraphs.length && phType !== 'sldNum' && phType !== 'ftr' && phType !== 'dt') {
            items.push({ kind: 'text', role: role || 'body', paragraphs, layerId, zIndex, bounds, name: layer.name });
          }
        } else if (tag === 'pic') {
          const nvPicPr = node.first('nvPicPr');
          const cNvPr = nvPicPr?.first('cNvPr');
          const shapeId = cNvPr?.attr('id') || '';
          const rawName = (cNvPr?.attr('name') || '').trim();
          const descr = (cNvPr?.attr('descr') || '').trim();
          const blip = node.firstDescendant('blip');
          const rId = blip?.attr('embed') || blip?.attr('link') || '';
          const mediaInfo = rId && mediaUrls?.has(rId) ? mediaUrls.get(rId) : null;
          const relInfo = rId && rels?.has(rId) ? rels.get(rId) : null;
          const imageName = mediaInfo?.name || (relInfo?.part ? relInfo.part.split('/').at(-1) : '') || rawName || 'image';

          const spPr = node.first('spPr');
          const rawRect = parseXfrmRect(spPr?.first('xfrm'));
          const mappedRect = rawRect ? transform.mapRect(rawRect) : null;
          const bounds = emuRectToBounds(mappedRect, slideCx, slideCy);
          const strokeInfo = parseDrawingStroke(spPr);
          const prstGeom = spPr?.first('prstGeom')?.attr('prst') || 'rect';

          kindCounts.image++;
          const fallbackLabel = `Image ${kindCounts.image}`;
          const layerId = nextLayerId(shapeId);
          const zIndex = layers.length;
          const layer = {
            layerId,
            shapeId,
            kind: 'image',
            name: formatLayerDisplayName(rawName || imageName, fallbackLabel, descr),
            rawName: rawName || fallbackLabel,
            zIndex,
            parentGroupId,
            depth,
            childIds: [],
            bounds,
            rotation: rawRect?.rotation || 0,
            style: {
              fill: null,
              fillOpacity: 1,
              stroke: strokeInfo.stroke,
              strokeWidthPx: strokeInfo.strokeWidthPx,
              shapePreset: prstGeom,
            },
            role: null,
            paragraphs: [],
            text: descr,
            textPreview: compactTextSnippet(descr, 48),
            rId,
            mediaPath: relInfo?.part || '',
            url: mediaInfo?.url || '',
            imageName,
          };
          layers.push(layer);
          emittedIds.push(layerId);
          if (mediaInfo?.url) {
            items.push({ kind: 'image', url: mediaInfo.url, name: imageName, layerId, zIndex, bounds });
          }
        } else if (tag === 'graphicFrame') {
          const nvPr = node.first('nvGraphicFramePr');
          const cNvPr = nvPr?.first('cNvPr');
          const shapeId = cNvPr?.attr('id') || '';
          const rawName = (cNvPr?.attr('name') || '').trim();
          const rawRect = parseXfrmRect(node.first('xfrm'));
          const mappedRect = rawRect ? transform.mapRect(rawRect) : null;
          const bounds = emuRectToBounds(mappedRect, slideCx, slideCy);

          const tbl = node.firstDescendant('tbl');
          if (tbl) {
            const rows = tbl.kids('tr').slice(0, MAX_ROWS).map((tr) =>
              tr.kids('tc').slice(0, MAX_COLS).map((tc) =>
                tc.descendants('p').map((p) => p.descendants('t').map((t) => t.textContent()).join('')).filter(Boolean).join('\n')));
            if (!rows.length && !bounds.hasExplicitBounds) continue;
            kindCounts.table++;
            const fallbackLabel = `Table ${kindCounts.table}`;
            const tableText = rows.map((r) => r.join('\t')).join('\n').trim();
            const firstRowSummary = rows[0]?.filter(Boolean).slice(0, 3).join(' · ') || `${rows.length}×${rows[0]?.length || 0}`;
            const textPreview = compactTextSnippet(firstRowSummary, 48);
            const layerId = nextLayerId(shapeId);
            const zIndex = layers.length;
            const layer = {
              layerId,
              shapeId,
              kind: 'table',
              name: formatLayerDisplayName(rawName, fallbackLabel, textPreview),
              rawName: rawName || fallbackLabel,
              zIndex,
              parentGroupId,
              depth,
              childIds: [],
              bounds,
              rotation: rawRect?.rotation || 0,
              style: { fill: null, fillOpacity: 1, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' },
              role: null,
              paragraphs: [],
              text: tableText,
              textPreview,
              rows,
            };
            layers.push(layer);
            emittedIds.push(layerId);
            if (rows.length) items.push({ kind: 'table', rows, layerId, zIndex, bounds, name: layer.name });
          } else if (bounds.hasExplicitBounds) {
            // Chart or SmartArt graphicFrame
            const isChart = Boolean(node.firstDescendant('chart'));
            kindCounts.shape++;
            const fallbackLabel = isChart ? `Chart ${kindCounts.shape}` : `Graphic ${kindCounts.shape}`;
            const layerId = nextLayerId(shapeId);
            const zIndex = layers.length;
            layers.push({
              layerId,
              shapeId,
              kind: 'shape',
              subKind: isChart ? 'chart' : 'graphic',
              name: rawName || fallbackLabel,
              rawName: rawName || fallbackLabel,
              zIndex,
              parentGroupId,
              depth,
              childIds: [],
              bounds,
              rotation: rawRect?.rotation || 0,
              style: { fill: null, fillOpacity: 1, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' },
              role: null,
              paragraphs: [],
              text: '',
              textPreview: isChart ? 'Embedded chart' : '',
            });
            emittedIds.push(layerId);
          }
        } else if (tag === 'grpSp') {
          const nvGrp = node.first('nvGrpSpPr');
          const cNvPr = nvGrp?.first('cNvPr');
          const shapeId = cNvPr?.attr('id') || '';
          const rawName = (cNvPr?.attr('name') || '').trim();
          const grpXfrm = parseXfrmRect(node.first('grpSpPr')?.first('xfrm'));
          const mappedGroupRect = grpXfrm ? transform.mapRect(grpXfrm) : null;
          const groupBounds = emuRectToBounds(mappedGroupRect, slideCx, slideCy);

          let childTransform = transform;
          if (grpXfrm && grpXfrm.ch && grpXfrm.ch.cx > 0 && grpXfrm.ch.cy > 0 && grpXfrm.cx > 0 && grpXfrm.cy > 0) {
            const sx = grpXfrm.cx / grpXfrm.ch.cx;
            const sy = grpXfrm.cy / grpXfrm.ch.cy;
            childTransform = {
              mapRect(childRect) {
                if (!childRect) return null;
                const localInParent = {
                  x: grpXfrm.x + (childRect.x - grpXfrm.ch.x) * sx,
                  y: grpXfrm.y + (childRect.y - grpXfrm.ch.y) * sy,
                  cx: childRect.cx * sx,
                  cy: childRect.cy * sy,
                };
                return transform.mapRect(localInParent);
              },
            };
          }

          kindCounts.group++;
          const fallbackLabel = `Group ${kindCounts.group}`;
          const groupId = nextLayerId(shapeId);
          const groupZ = layers.length;
          const groupLayer = {
            layerId: groupId,
            shapeId,
            kind: 'group',
            name: rawName || fallbackLabel,
            rawName: rawName || fallbackLabel,
            zIndex: groupZ,
            parentGroupId,
            depth,
            childIds: [],
            bounds: groupBounds,
            rotation: grpXfrm?.rotation || 0,
            style: { fill: null, fillOpacity: 0, stroke: null, strokeWidthPx: 0, shapePreset: 'rect' },
            role: null,
            paragraphs: [],
            text: '',
            textPreview: '',
          };
          layers.push(groupLayer);
          const childIds = walkChildren(node, childTransform, groupId, depth + 1);
          groupLayer.childIds = childIds;

          // Compose group text summary & fallback union bounds if group xfrm was omitted
          const descendants = layers.slice(groupZ + 1);
          const childTexts = descendants.map((d) => d.text).filter(Boolean);
          if (childTexts.length) {
            groupLayer.text = childTexts.join('\n');
            groupLayer.textPreview = compactTextSnippet(childTexts[0], 48);
          }
          if (!groupLayer.bounds.hasExplicitBounds && descendants.length) {
            const valid = descendants.filter((d) => d.bounds.hasExplicitBounds);
            if (valid.length) {
              const minX = Math.min(...valid.map((d) => d.bounds.x));
              const minY = Math.min(...valid.map((d) => d.bounds.y));
              const maxX = Math.max(...valid.map((d) => d.bounds.x + d.bounds.w));
              const maxY = Math.max(...valid.map((d) => d.bounds.y + d.bounds.h));
              groupLayer.bounds = {
                x: roundPct(minX),
                y: roundPct(minY),
                w: roundPct(Math.max(1, maxX - minX)),
                h: roundPct(Math.max(1, maxY - minY)),
                emu: null,
                hasExplicitBounds: true,
              };
            }
          }
          emittedIds.push(groupId);
        }
      }
      return emittedIds;
    };

    walkChildren(spTree, identityTransform, null, 0);

    // Assign clean automatic stacked bounds to any layers that lacked explicit xfrm coordinates.
    const boundless = layers.filter((l) => !l.bounds.hasExplicitBounds && l.kind !== 'group');
    if (boundless.length) {
      let curY = 7;
      for (const l of boundless) {
        const h = l.role === 'title' ? 16 : l.role === 'subtitle' ? 11 : l.kind === 'image' ? 34 : l.kind === 'table' ? 28 : 18;
        l.bounds = {
          x: 6,
          y: roundPct(Math.min(84, curY)),
          w: 88,
          h: roundPct(Math.min(h, Math.max(10, 94 - curY))),
          emu: null,
          hasExplicitBounds: false,
        };
        curY += h + 3;
      }
    }

    annotateLayerCoverage(layers);

    // Speaker notes
    let notes = '';
    if (notesXml) {
      try {
        const ndoc = parseXmlTree(notesXml);
        const lines = [];
        for (const sp of ndoc.descendants('sp')) {
          const phType = sp.firstDescendant('ph')?.attr('type') || '';
          if (phType === 'sldNum' || phType === 'sldImg') continue;
          const tx = sp.first('txBody');
          if (!tx) continue;
          for (const p of tx.kids('p')) {
            const line = p.descendants('t').map((t) => t.textContent()).join('').trim();
            if (line) lines.push(line);
          }
        }
        notes = lines.join('\n');
      } catch { /* ignore broken notes */ }
    }

    return {
      items,
      layers,
      notes,
      background: bgFill.fill || null,
      slideSize: {
        cx: slideCx,
        cy: slideCy,
        widthIn: Number((slideCx / EMU_PER_INCH).toFixed(2)),
        heightIn: Number((slideCy / EMU_PER_INCH).toFixed(2)),
        aspectRatio: slideCx / slideCy,
      },
    };
  }

  /**
   * Orders slide layers for a top-to-bottom Layers panel: frontmost at top, backmost at bottom,
   * keeping each group's children directly beneath it in front-to-back order.
   */
  function orderLayersForPanel(layers) {
    if (!Array.isArray(layers) || !layers.length) return [];
    const byParent = new Map();
    for (const layer of layers) {
      const key = layer.parentGroupId || '__root__';
      let list = byParent.get(key);
      if (!list) { list = []; byParent.set(key, list); }
      list.push(layer);
    }
    const ordered = [];
    const emit = (parentKey) => {
      const siblings = (byParent.get(parentKey) || []).slice().sort((a, b) => b.zIndex - a.zIndex);
      for (const layer of siblings) {
        ordered.push(layer);
        if (layer.kind === 'group') emit(layer.layerId);
      }
    };
    emit('__root__');
    return ordered;
  }

  /** Returns all layers covering `(xPct, yPct)` sorted frontmost first (descending `zIndex`). */
  function hitTestLayers(layers, xPct, yPct, { includeGroups = false } = {}) {
    if (!Array.isArray(layers) || !Number.isFinite(xPct) || !Number.isFinite(yPct)) return [];
    const hits = [];
    for (let i = layers.length - 1; i >= 0; i--) {
      const layer = layers[i];
      if (!includeGroups && layer.kind === 'group') continue;
      if (pointInBounds(layer.bounds, xPct, yPct)) hits.push(layer);
    }
    return hits.sort((a, b) => b.zIndex - a.zIndex);
  }

  /**
   * Cycles through layers overlapping `(xPct, yPct)` from frontmost to backmost, wrapping around.
   * Used for Alt+Click and the "Cycle underneath" action on covered slide objects.
   */
  function cycleLayerAtPoint(layers, xPct, yPct, currentLayerId = null, options = {}) {
    const hits = hitTestLayers(layers, xPct, yPct, options);
    if (!hits.length) return { layer: null, hits, index: -1 };
    const curIdx = currentLayerId ? hits.findIndex((l) => l.layerId === currentLayerId) : -1;
    const nextIdx = curIdx >= 0 ? (curIdx + 1) % hits.length : 0;
    return { layer: hits[nextIdx], hits, index: nextIdx };
  }

  /** Returns the overlapping stack (frontmost first) intersecting a given layer's bounding box. */
  function findOverlappingStack(layers, targetLayerId) {
    if (!Array.isArray(layers) || !targetLayerId) return [];
    const target = layers.find((l) => l.layerId === targetLayerId);
    if (!target) return [];
    const cx = target.bounds.x + target.bounds.w / 2;
    const cy = target.bounds.y + target.bounds.h / 2;
    const byPoint = hitTestLayers(layers, cx, cy, { includeGroups: false });
    if (byPoint.length > 1 && byPoint.some((l) => l.layerId === targetLayerId)) return byPoint;
    return layers
      .filter((l) => l.kind !== 'group' && boundsOverlap(target.bounds, l.bounds))
      .sort((a, b) => b.zIndex - a.zIndex);
  }

  /** Parses `ppt/presentation.xml` + rels to return slide dimensions and ordered slide part paths. */
  function parsePptxPresentation(presXml, relsXml = null, zipNames = null) {
    const rels = new Map();
    if (relsXml) {
      const rdoc = parseXmlTree(relsXml);
      for (const rel of rdoc.descendants('Relationship')) {
        const id = rel.attr('Id');
        const target = rel.attr('Target');
        const part = resolveRelPath('ppt/presentation.xml', target);
        if (id && part) rels.set(id, { part, type: rel.attr('Type') || '' });
      }
    }
    let slideCx = DEFAULT_SLIDE_CX;
    let slideCy = DEFAULT_SLIDE_CY;
    let slideParts = [];
    if (presXml) {
      const pdoc = parseXmlTree(presXml);
      const sldSz = pdoc.firstDescendant('sldSz');
      const cx = Number(sldSz?.attr('cx'));
      const cy = Number(sldSz?.attr('cy'));
      if (cx > 0 && cy > 0) { slideCx = cx; slideCy = cy; }
      for (const sldId of pdoc.descendants('sldId')) {
        const rId = sldId.attr('id');
        const target = rels.get(rId)?.part;
        if (target && (!zipNames || zipNames.includes(target))) slideParts.push(target);
      }
    }
    if (!slideParts.length && Array.isArray(zipNames)) {
      slideParts = zipNames
        .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
        .sort((a, b) => Number(/slide(\d+)/i.exec(a)?.[1] || 0) - Number(/slide(\d+)/i.exec(b)?.[1] || 0));
    }
    return {
      slideSize: { cx: slideCx, cy: slideCy, aspectRatio: slideCx / slideCy },
      slideParts,
    };
  }

  /** Parses a `.pptx` ZIP reader (`{ names(), text(part), bytes(part), has(part) }`) into structured slides + layers. */
  async function parsePptxZip(zip) {
    const names = typeof zip.names === 'function' ? zip.names() : [];
    const presXml = await zip.text('ppt/presentation.xml');
    const presRelsXml = await zip.text('ppt/_rels/presentation.xml.rels');
    const pres = parsePptxPresentation(presXml, presRelsXml, names);
    const slides = [];
    for (let idx = 0; idx < pres.slideParts.length; idx++) {
      const part = pres.slideParts[idx];
      const slideXml = await zip.text(part);
      if (!slideXml) continue;
      const relsPart = part.replace(/\/([^/]+)$/, '/_rels/$1.rels');
      const relsXml = await zip.text(relsPart);
      const rels = new Map();
      let notesXml = null;
      if (relsXml) {
        const rdoc = parseXmlTree(relsXml);
        for (const rel of rdoc.descendants('Relationship')) {
          const id = rel.attr('Id');
          const target = rel.attr('Target');
          const type = rel.attr('Type') || '';
          const resolved = resolveRelPath(part, target);
          if (id && resolved) {
            rels.set(id, { part: resolved, type });
            if (!notesXml && (/notesSlide/i.test(type) || /notesSlides\/notesSlide/i.test(resolved))) {
              notesXml = await zip.text(resolved);
            }
          }
        }
      }
      const parsed = parsePptxSlide(slideXml, {
        slideWidthEmu: pres.slideSize.cx,
        slideHeightEmu: pres.slideSize.cy,
        slideIndex: idx,
        rels,
        notesXml,
      });
      slides.push({ index: idx, part, ...parsed });
    }
    return { slideSize: pres.slideSize, slides };
  }

  /** Opens a `.pptx` ZIP byte buffer (stored or deflate) in either Node or browser and parses all slides + layers. */
  async function parsePptxBytes(bytes) {
    const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (!isZipMagic(arr)) throw new Error('This is not a readable PowerPoint (.pptx) file');
    const view = new DataView(arr.buffer, arr.byteOffset, arr.byteLength);
    let end = -1;
    for (let i = arr.length - 22; i >= Math.max(0, arr.length - 65557); i--) {
      if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
    }
    if (end < 0) throw new Error('This is not a readable PowerPoint (.pptx) file');
    const count = view.getUint16(end + 10, true);
    const entries = new Map();
    const lower = new Map();
    let p = view.getUint32(end + 16, true);
    for (let n = 0; n < count && p + 46 <= arr.length && view.getUint32(p, true) === 0x02014b50; n++) {
      const nameLen = view.getUint16(p + 28, true);
      const entryName = decodeText(arr.subarray(p + 46, p + 46 + nameLen), 'utf-8');
      entries.set(entryName, {
        method: view.getUint16(p + 10, true),
        size: view.getUint32(p + 20, true),
        offset: view.getUint32(p + 42, true),
      });
      lower.set(entryName.toLowerCase(), entryName);
      p += 46 + nameLen + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
    }
    const lookup = (name) => {
      const clean = String(name || '').replace(/^\/+/, '');
      return entries.get(clean) || entries.get(lower.get(clean.toLowerCase()));
    };
    const inflateRaw = async (raw) => {
      if (typeof DecompressionStream === 'function') {
        const reader = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.length;
          if (total > MAX_DECOMPRESSED) { reader.cancel().catch(() => {}); throw new Error('Slide part exceeds preview limit'); }
          chunks.push(value);
        }
        const out = new Uint8Array(total);
        let at = 0;
        for (const c of chunks) { out.set(c, at); at += c.length; }
        return out;
      }
      if (typeof require === 'function') {
        const zlib = require('node:zlib');
        return new Uint8Array(zlib.inflateRawSync(raw));
      }
      throw new Error('Deflate decompression unavailable');
    };
    const readEntry = async (name) => {
      const entry = lookup(name);
      if (!entry) return null;
      const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
      const raw = arr.subarray(start, start + entry.size);
      if (entry.method === 0) return raw;
      if (entry.method === 8) return inflateRaw(raw);
      throw new Error('Unsupported ZIP compression method');
    };
    const zip = {
      has: (name) => Boolean(lookup(name)),
      names: () => [...entries.keys()],
      bytes: readEntry,
      async text(name) {
        const data = await readEntry(name);
        return data ? decodeText(data, 'utf-8') : null;
      },
    };
    return parsePptxZip(zip);
  }

  const api = {
    mimeForImage,
    resolveRelPath,
    isZipMagic,
    isCfbMagic,
    openCfb,
    parseRtf,
    parseDoc,
    parseXls,
    decodeRk,
    uncompressSnappy,
    decompressIwa,
    extractIwaContent,
    extractLegacyIworkXml,
    parseIworkZip,
    parseXmlTree,
    parsePptxPresentation,
    parsePptxSlide,
    parsePptxZip,
    parsePptxBytes,
    orderLayersForPanel,
    hitTestLayers,
    cycleLayerAtPoint,
    findOverlappingStack,
    boundsOverlap,
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.officeParsers = api;
})();
