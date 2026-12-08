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

    function readChain(startSec, maxBytes) {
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
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else window.officeParsers = api;
})();
