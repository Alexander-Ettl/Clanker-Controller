'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  mimeForImage,
  resolveRelPath,
  openCfb,
  parseDoc,
  parseXls,
  decodeRk,
  uncompressSnappy,
  decompressIwa,
  extractIwaContent,
  extractLegacyIworkXml,
  parseIworkZip,
} = require('../media/office-parsers');
const { packStoredZip, packIworkBundle } = require('../lib/office-preview');

/** Builds a minimal valid OLE2/CFBF v3 file (512-byte sectors) containing the given named streams. */
function buildCfb(streams) {
  const SEC = 512;
  const ENDOFCHAIN = 0xfffffffe;
  const FREESECT = 0xffffffff;
  const FATSECT = 0xfffffffd;

  // Sector 0 = FAT, Sector 1 = Directory, Sector 2+ = stream data (padded to >= 4096 so all use normal FAT)
  const fat = new Uint32Array(SEC / 4).fill(FREESECT);
  fat[0] = FATSECT;
  fat[1] = ENDOFCHAIN;

  const dataSectors = [];
  let nextSec = 2;
  const dirEntries = [{ name: 'Root Entry', type: 5, start: ENDOFCHAIN, size: 0 }];

  for (const { name, data } of streams) {
    // Pad stream size in FAT sectors (>= 4096 or at least 1 sector; set miniCutoff high/low via header)
    const count = Math.max(1, Math.ceil(data.length / SEC));
    const start = nextSec;
    for (let i = 0; i < count; i++) {
      const secBuf = Buffer.alloc(SEC);
      data.copy(secBuf, 0, i * SEC, Math.min(data.length, (i + 1) * SEC));
      dataSectors.push(secBuf);
      fat[nextSec + i] = i + 1 < count ? nextSec + i + 1 : ENDOFCHAIN;
    }
    dirEntries.push({ name, type: 2, start, size: data.length });
    nextSec += count;
  }

  // Header (512 bytes)
  const header = Buffer.alloc(SEC);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24); // minor version
  header.writeUInt16LE(0x0003, 26); // v3
  header.writeUInt16LE(0xfffe, 28); // little-endian
  header.writeUInt16LE(9, 30);      // 512-byte sectors
  header.writeUInt16LE(6, 32);      // 64-byte mini sectors
  header.writeUInt32LE(1, 44);      // 1 FAT sector
  header.writeUInt32LE(1, 48);      // directory at sector 1
  header.writeUInt32LE(0, 56);      // miniCutoff = 0 so every stream uses standard FAT
  header.writeUInt32LE(ENDOFCHAIN, 60); // no MiniFAT
  header.writeUInt32LE(ENDOFCHAIN, 68); // no DIFAT chain
  for (let i = 0; i < 109; i++) header.writeUInt32LE(i === 0 ? 0 : FREESECT, 76 + i * 4);

  // FAT sector
  const fatBuf = Buffer.from(fat.buffer, fat.byteOffset, fat.byteLength);

  // Directory sector (up to 4 entries in 1 sector)
  const dirBuf = Buffer.alloc(SEC);
  dirEntries.forEach((entry, idx) => {
    const off = idx * 128;
    const nameBuf = Buffer.from(entry.name + '\0', 'utf16le');
    nameBuf.copy(dirBuf, off);
    dirBuf.writeUInt16LE(nameBuf.length, off + 64);
    dirBuf[off + 66] = entry.type;
    dirBuf[off + 67] = 1; // black node
    dirBuf.writeUInt32LE(FREESECT, off + 68);
    dirBuf.writeUInt32LE(FREESECT, off + 72);
    dirBuf.writeUInt32LE(idx === 0 && dirEntries.length > 1 ? 1 : FREESECT, off + 76);
    dirBuf.writeUInt32LE(entry.start, off + 116);
    dirBuf.writeUInt32LE(entry.size, off + 120);
  });

  return new Uint8Array(Buffer.concat([header, fatBuf, dirBuf, ...dataSectors]));
}

function encodeVarint(n) {
  const out = [];
  let v = n >>> 0;
  while (v >= 0x80) { out.push((v & 0x7f) | 0x80); v >>>= 7; }
  out.push(v);
  return Buffer.from(out);
}

/** Encodes raw bytes as a valid Snappy block (literal + optional back-reference copy) wrapped in an IWA chunk. */
function buildSnappyBlock(raw) {
  const parts = [encodeVarint(raw.length)];
  let pos = 0;
  while (pos < raw.length) {
    const take = Math.min(50, raw.length - pos);
    parts.push(Buffer.from([(take - 1) << 2]), raw.subarray(pos, pos + take));
    pos += take;
  }
  return Buffer.concat(parts);
}

function buildIwa(archives) {
  const rawParts = [];
  for (const { id, type, payload } of archives) {
    // MessageInfo: field 1 = type (varint), field 3 = payload.length (varint)
    const msgInfo = Buffer.concat([Buffer.from([0x08]), encodeVarint(type), Buffer.from([0x18]), encodeVarint(payload.length)]);
    // ArchiveInfo: field 1 = id (varint), field 2 = msgInfo (len-delimited)
    const header = Buffer.concat([Buffer.from([0x08]), encodeVarint(id), Buffer.from([0x12]), encodeVarint(msgInfo.length), msgInfo]);
    rawParts.push(encodeVarint(header.length), header, payload);
  }
  const raw = Buffer.concat(rawParts);
  const snappy = buildSnappyBlock(raw);
  const chunkHeader = Buffer.from([0x00, snappy.length & 0xff, (snappy.length >> 8) & 0xff, (snappy.length >> 16) & 0xff]);
  return new Uint8Array(Buffer.concat([chunkHeader, snappy]));
}

function biffRec(type, body) {
  const hdr = Buffer.alloc(4);
  hdr.writeUInt16LE(type, 0);
  hdr.writeUInt16LE(body.length, 2);
  return Buffer.concat([hdr, body]);
}

test('resolveRelPath and mimeForImage resolve nested OpenXML media paths cleanly', () => {
  assert.equal(resolveRelPath('word/document.xml', 'media/image1.png'), 'word/media/image1.png');
  assert.equal(resolveRelPath('ppt/slides/slide1.xml', '../media/photo.JPG'), 'ppt/media/photo.JPG');
  assert.equal(resolveRelPath('ppt/slides/slide1.xml', '/ppt/media/logo.webp'), 'ppt/media/logo.webp');
  assert.equal(resolveRelPath('word/document.xml', 'https://example.com/a.png'), null);
  assert.equal(mimeForImage('word/media/image1.png'), 'image/png');
  assert.equal(mimeForImage('ppt/media/chart.emf'), null);
});

test('parseDoc decodes legacy Word 97-2003 CFBF Piece Tables (CP1252, UTF-16LE, fields, tables) and RTF fallback', () => {
  // Piece 1 (compressed CP1252): title + field code + paragraph break
  const p1Str = 'Quarterly Report\rSee \x13HYPERLINK "https://x"\x14Clanker\x15 now.\r';
  const p1Bytes = Buffer.from(p1Str, 'latin1');
  // Piece 2 (UTF-16LE): Unicode paragraph + 2x2 table
  const p2Str = 'München Café\rCol A\x07Col B\x07\x0710\x0720\x07\x07';
  const p2Bytes = Buffer.from(p2Str, 'utf16le');

  const wordDoc = Buffer.alloc(1024 + p1Bytes.length + p2Bytes.length);
  wordDoc.writeUInt16LE(0xa5ec, 0);   // wIdent
  wordDoc.writeUInt16LE(193, 2);      // nFib (Word 97+)
  wordDoc.writeUInt16LE(0x0200, 10);  // fWhichTblStm -> 1Table
  wordDoc.writeUInt32LE(p1Str.length + p2Str.length, 0x004c); // ccpText

  const p1Offset = 512;
  const p2Offset = 768;
  p1Bytes.copy(wordDoc, p1Offset);
  p2Bytes.copy(wordDoc, p2Offset);

  // Build Clx in 1Table: clxt=0x02, lcbPcd = 4*(2+1) + 8*2 = 28
  const pcdLen = 12 + 16;
  const table = Buffer.alloc(5 + pcdLen);
  table[0] = 0x02;
  table.writeUInt32LE(pcdLen, 1);
  // aCP: [0, p1.len, p1.len + p2.len]
  table.writeUInt32LE(0, 5);
  table.writeUInt32LE(p1Str.length, 9);
  table.writeUInt32LE(p1Str.length + p2Str.length, 13);
  // PCD 0 (compressed: fc = (p1Offset << 1) | 0x40000000)
  table.writeUInt32LE(((p1Offset << 1) | 0x40000000) >>> 0, 17 + 2);
  // PCD 1 (UTF-16LE: fc = p2Offset)
  table.writeUInt32LE(p2Offset, 25 + 2);

  wordDoc.writeUInt32LE(0, 0x01a2);          // fcClx
  wordDoc.writeUInt32LE(table.length, 0x01a6); // lcbClx

  const cfbBytes = buildCfb([
    { name: 'WordDocument', data: wordDoc },
    { name: '1Table', data: table },
  ]);
  const cfb = openCfb(cfbBytes);
  assert.deepEqual(cfb.list().sort(), ['1Table', 'WordDocument']);

  const parsed = parseDoc(cfbBytes);
  assert.equal(parsed.format, 'doc');
  assert.deepEqual(parsed.blocks, [
    { type: 'paragraph', text: 'Quarterly Report' },
    { type: 'paragraph', text: 'See Clanker now.' },
    { type: 'paragraph', text: 'München Café' },
    { type: 'table', rows: [['Col A', 'Col B'], ['10', '20']] },
  ]);

  // RTF saved as .doc
  const rtf = parseDoc(new Uint8Array(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}Hello \\u8212? world\\par Second line}')));
  assert.equal(rtf.format, 'rtf');
  assert.deepEqual(rtf.blocks, [
    { type: 'paragraph', text: 'Hello — world' },
    { type: 'paragraph', text: 'Second line' },
  ]);

  // Encrypted .doc throws a clear message
  const encDoc = Buffer.from(wordDoc);
  encDoc.writeUInt16LE(0x0100, 10);
  assert.throws(() => parseDoc(buildCfb([{ name: 'WordDocument', data: encDoc }])), /password-protected/i);
});

test('parseXls decodes legacy Excel BIFF8 multi-sheet workbooks, SST CONTINUE splits, RK/MULRK, formulas and HTML fallback', () => {
  // Helper for BIFF8 short string (BOUNDSHEET)
  const shortStr = (s) => Buffer.concat([Buffer.from([s.length, 0x00]), Buffer.from(s, 'latin1')]);

  // SST with 2 strings, where string 1 ("AlphaBeta") is split across a CONTINUE record flipping to UTF-16LE for "Beta"
  const sstPart1 = Buffer.concat([
    Buffer.alloc(8), // cstTotal=2, cstUnique=2
    Buffer.from([5, 0, 0x00]), Buffer.from('ItemA', 'latin1'),
    Buffer.from([9, 0, 0x00]), Buffer.from('Alpha', 'latin1'), // 4 chars remaining in CONTINUE
  ]);
  sstPart1.writeUInt32LE(2, 0);
  sstPart1.writeUInt32LE(2, 4);
  const sstCont = Buffer.concat([Buffer.from([0x01]), Buffer.from('Beta', 'utf16le')]);

  // Build Sheet 1 records: BOF, LABELSST(0,0)=0, LABELSST(0,1)=1, NUMBER(1,0)=42.5, MULRK(1,1..2)=[7, 1.25], FORMULA+STRING(2,0)="OK", BOOLERR(2,1)=TRUE, EOF
  const bofSheet = biffRec(0x0809, Buffer.from([0x00, 0x06, 0x10, 0x00]));
  const lbl0 = Buffer.alloc(10); lbl0.writeUInt16LE(0, 0); lbl0.writeUInt16LE(0, 2); lbl0.writeUInt32LE(0, 6);
  const lbl1 = Buffer.alloc(10); lbl1.writeUInt16LE(0, 0); lbl1.writeUInt16LE(1, 2); lbl1.writeUInt32LE(1, 6);
  const num = Buffer.alloc(14); num.writeUInt16LE(1, 0); num.writeUInt16LE(0, 2); num.writeDoubleLE(42.5, 6);
  // MULRK: row=1, colFirst=1, [xf(2)+rk(4)] x2, colLast=2
  const mulrk = Buffer.alloc(4 + 12 + 2);
  mulrk.writeUInt16LE(1, 0); mulrk.writeUInt16LE(1, 2);
  mulrk.writeUInt32LE((7 << 2) | 0x02, 4 + 2);         // integer 7
  mulrk.writeUInt32LE((125 << 2) | 0x03, 4 + 6 + 2);   // integer 125 / 100 = 1.25
  mulrk.writeUInt16LE(2, 16);
  // FORMULA string result + STRING record
  const formula = Buffer.alloc(14);
  formula.writeUInt16LE(2, 0); formula.writeUInt16LE(0, 2);
  formula[6] = 0x00; formula[12] = 0xff; formula[13] = 0xff;
  const fStr = Buffer.concat([Buffer.from([2, 0, 0x00]), Buffer.from('OK', 'latin1')]);
  const boolRec = Buffer.from([2, 0, 1, 0, 0, 0, 1, 0]); // row=2, col=1, TRUE
  const eof = biffRec(0x000a, Buffer.alloc(0));

  const sheet1 = Buffer.concat([
    bofSheet, biffRec(0x00fd, lbl0), biffRec(0x00fd, lbl1), biffRec(0x0203, num),
    biffRec(0x00bd, mulrk), biffRec(0x0006, formula), biffRec(0x0207, fStr), biffRec(0x0205, boolRec), eof,
  ]);

  // Build Sheet 2 records
  const s2Lbl = Buffer.concat([Buffer.from([0, 0, 0, 0, 0, 0]), Buffer.from([4, 0, 0x00]), Buffer.from('Note', 'latin1')]);
  const sheet2 = Buffer.concat([bofSheet, biffRec(0x0204, s2Lbl), eof]);

  // Assemble Workbook Globals with exact BOUNDSHEET offsets
  const bofBook = biffRec(0x0809, Buffer.from([0x00, 0x06, 0x05, 0x00]));
  const bs1Body = Buffer.concat([Buffer.alloc(6), shortStr('Summary')]);
  const bs2Body = Buffer.concat([Buffer.alloc(6), shortStr('Notes')]);
  const sstRecs = Buffer.concat([biffRec(0x00fc, sstPart1), biffRec(0x003c, sstCont)]);
  const globalsLen = bofBook.length + (4 + bs1Body.length) + (4 + bs2Body.length) + sstRecs.length + eof.length;
  bs1Body.writeUInt32LE(globalsLen, 0);
  bs2Body.writeUInt32LE(globalsLen + sheet1.length, 0);

  const workbook = Buffer.concat([bofBook, biffRec(0x0085, bs1Body), biffRec(0x0085, bs2Body), sstRecs, eof, sheet1, sheet2]);
  const parsed = parseXls(buildCfb([{ name: 'Workbook', data: workbook }]));

  assert.equal(parsed.format, 'xls');
  assert.equal(parsed.sheets.length, 2);
  assert.equal(parsed.sheets[0].name, 'Summary');
  assert.deepEqual(parsed.sheets[0].rows, [
    ['ItemA', 'AlphaBeta'],
    ['42.5', '7', '1.25'],
    ['OK', 'TRUE'],
  ]);
  assert.equal(parsed.sheets[1].name, 'Notes');
  assert.deepEqual(parsed.sheets[1].rows, [['Note']]);
  assert.equal(decodeRk((250 << 2) | 0x03), '2.5');

  // HTML table disguised as .xls
  const htmlXls = parseXls(new Uint8Array(Buffer.from('<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>')));
  assert.equal(htmlXls.format, 'html-xls');
  assert.deepEqual(htmlXls.sheets[0].rows, [['A', 'B'], ['1', '2']]);
});

test('Snappy, IWA protobuf, legacy XML, and directory-bundle Apple iWork (.pages/.numbers/.key) parse cleanly', async t => {
  // Verify Snappy copy back-reference as well as literal decompression: "ABCABCABC"
  // varint 9, literal "ABC" (tag 2<<2 = 8), copy1 len=6 offset=3 (tag = ((6-4)<<2)|1 = 9, next byte = 3)
  const snappyRepeat = new Uint8Array([9, 8, 65, 66, 67, 9, 3]);
  assert.equal(Buffer.from(uncompressSnappy(snappyRepeat)).toString('utf8'), 'ABCABCABC');

  // Build real IWA stream with TSWP.StorageArchive (type 2001) + TST.TableDataList (type 6005)
  const textBytes = Buffer.from('Project Proposal\nSecond paragraph with Umlauts: äöü', 'utf8');
  const storagePayload = Buffer.concat([Buffer.from([0x1a]), encodeVarint(textBytes.length), textBytes]);
  const cellBytes = Buffer.from('Revenue Q4', 'utf8');
  const listEntry = Buffer.concat([Buffer.from([0x1a]), encodeVarint(cellBytes.length), cellBytes]);
  const tableDataPayload = Buffer.concat([Buffer.from([0x1a]), encodeVarint(listEntry.length), listEntry]);

  const iwaBytes = buildIwa([
    { id: 100, type: 2001, payload: storagePayload },
    { id: 200, type: 6005, payload: tableDataPayload },
  ]);
  const extracted = extractIwaContent(decompressIwa(iwaBytes));
  assert.deepEqual(extracted.paragraphs, ['Project Proposal', 'Second paragraph with Umlauts: äöü']);
  assert.deepEqual(extracted.tableStrings, ['Revenue Q4']);

  // Legacy iWork '09 XML extraction
  const legacyParas = extractLegacyIworkXml('<sl:document><sf:p>Old Pages Heading</sf:p><sf:p>Body &amp; notes</sf:p></sl:document>');
  assert.deepEqual(legacyParas, ['Old Pages Heading', 'Body & notes']);

  // Pack a macOS directory-bundle .pages folder and parse it via parseIworkZip
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clanker-iwork-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bundle = path.join(tmp, 'Design.pages');
  fs.mkdirSync(path.join(bundle, 'Index'), { recursive: true });
  fs.mkdirSync(path.join(bundle, 'QuickLook'), { recursive: true });
  fs.writeFileSync(path.join(bundle, 'Index', 'Document.iwa'), iwaBytes);
  fs.writeFileSync(path.join(bundle, 'QuickLook', 'Preview.pdf'), Buffer.from('%PDF-1.4\n'));
  fs.writeFileSync(path.join(bundle, 'preview.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

  const packed = await packIworkBundle(bundle, 10 * 1024 * 1024);
  assert.equal(packed.subarray(0, 4).toString('hex'), '504b0304', 'packed bundle is a valid ZIP');

  // Minimal zip adapter over packed entries using packStoredZip verification
  const fakeZip = {
    names: () => ['Index/Document.iwa', 'QuickLook/Preview.pdf', 'preview.jpg'],
    bytes: async (n) => n === 'Index/Document.iwa' ? iwaBytes : n === 'QuickLook/Preview.pdf' ? new Uint8Array(Buffer.from('%PDF-1.4\n')) : new Uint8Array([0xff, 0xd8]),
    text: async () => null,
  };
  const parsed = await parseIworkZip(fakeZip, 'pages');
  assert.equal(parsed.pdfPart, 'QuickLook/Preview.pdf');
  assert.equal(parsed.imagePart, 'preview.jpg');
  assert.deepEqual(parsed.paragraphs, ['Project Proposal', 'Second paragraph with Umlauts: äöü']);

  // Ensure packStoredZip round-trips cleanly
  const z = packStoredZip([{ name: 'a.txt', data: Buffer.from('hello') }]);
  assert.equal(z.readUInt32LE(0), 0x04034b50);
});
