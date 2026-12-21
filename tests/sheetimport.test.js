/* NoteClean — unit tests for Excel (.xlsx/.xlsm/.xls) & CSV/TSV import.
 * Run: node --test tests/sheetimport.test.js */
'use strict';
const path = require('path');
const zlib = require('zlib');
const test = require('node:test');
const assert = require('node:assert/strict');

for (const f of ['util', 'kdf', 'crypto', 'vault', 'store', 'sync']) {
  require(path.join(__dirname, '..', 'web', 'core', f + '.js'));
}
require(path.join(__dirname, '..', 'web', 'ui', 'noteimport.js'));
require(path.join(__dirname, '..', 'web', 'ui', 'sheetimport.js'));

const NC = globalThis.NC;
const SI = NC.sheetImport;
const FAST_KDF = { alg: 'pbkdf2-sha512', it: 1000, dkLen: 32 };

/* ==================== ZIP / XLSX builders ==================== */
function u16le(n) { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; }
function u32le(n) { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; }
function u64le(n) { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(n), 0); return b; }

function buildZip(files, opts = {}) {
  const method = opts.store ? 0 : 8;
  const zip64 = !!opts.zip64;
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw;

    const local = Buffer.concat([
      u32le(0x04034b50), u16le(20), u16le(0), u16le(method), u16le(0), u16le(0),
      u32le(0), u32le(comp.length), u32le(raw.length),
      u16le(nameBuf.length), u16le(0), nameBuf, comp
    ]);
    localParts.push(local);

    const extra = zip64
      ? Buffer.concat([u16le(0x0001), u16le(24), u64le(raw.length), u64le(comp.length), u64le(offset)])
      : Buffer.alloc(0);

    const cd = Buffer.concat([
      u32le(0x02014b50), u16le(45), u16le(45), u16le(0), u16le(method), u16le(0), u16le(0),
      u32le(0),
      u32le(zip64 ? 0xFFFFFFFF : comp.length),
      u32le(zip64 ? 0xFFFFFFFF : raw.length),
      u16le(nameBuf.length), u16le(extra.length), u16le(0), u16le(0), u16le(0), u32le(0),
      u32le(zip64 ? 0xFFFFFFFF : offset),
      nameBuf, extra
    ]);
    cdParts.push(cd);
    offset += local.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const count = Object.keys(files).length;
  const parts = [...localParts, cdBuf];

  if (zip64) {
    const z64Off = offset + cdBuf.length;
    const z64Eocd = Buffer.concat([
      u32le(0x06064b50), u64le(44), u16le(45), u16le(45), u32le(0), u32le(0),
      u64le(count), u64le(count), u64le(cdBuf.length), u64le(offset)
    ]);
    const z64Loc = Buffer.concat([u32le(0x07064b50), u32le(0), u64le(z64Off), u32le(1)]);
    const eocd = Buffer.concat([
      u32le(0x06054b50), u16le(0), u16le(0), u16le(0xFFFF), u16le(0xFFFF),
      u32le(0xFFFFFFFF), u32le(0xFFFFFFFF), u16le(0)
    ]);
    parts.push(z64Eocd, z64Loc, eocd);
  } else {
    const eocd = Buffer.concat([
      u32le(0x06054b50), u16le(0), u16le(0), u16le(count), u16le(count),
      u32le(cdBuf.length), u32le(offset), u16le(0)
    ]);
    parts.push(eocd);
  }
  return new Uint8Array(Buffer.concat(parts));
}

/* ==================== OLE2/CFB & BIFF8 builders ==================== */
function buildCfb(streams) {
  const SECTOR = 512;
  const FREESECT = 0xFFFFFFFF, ENDOFCHAIN = 0xFFFFFFFE, FATSECT = 0xFFFFFFFD;
  const names = Object.keys(streams);
  const entryBuffers = names.map((n) => Buffer.from(streams[n]));
  const streamSectors = entryBuffers.map((b) => Math.max(1, Math.ceil(b.length / SECTOR)));
  const totalStreamSectors = streamSectors.reduce((s, n) => s + n, 0);
  const dirCount = 1 + names.length;
  const dirSectors = Math.ceil(dirCount / 4);
  const contentSectors = dirSectors + totalStreamSectors;
  const fatSectors = Math.ceil((contentSectors + 1) / 128);
  const totalSectors = fatSectors + dirSectors + totalStreamSectors;

  const out = Buffer.alloc(SECTOR + totalSectors * SECTOR, 0);
  Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(out, 0);
  out.writeUInt16LE(0x003E, 24);
  out.writeUInt16LE(3, 26);
  out.writeUInt16LE(0xFFFE, 28);
  out.writeUInt16LE(9, 30);
  out.writeUInt16LE(6, 32);
  out.writeUInt32LE(fatSectors, 44);
  out.writeUInt32LE(fatSectors, 48); // dir starts right after FAT
  out.writeUInt32LE(4096, 56);
  out.writeUInt32LE(ENDOFCHAIN, 60);
  out.writeUInt32LE(0, 64);
  out.writeUInt32LE(ENDOFCHAIN, 68);
  out.writeUInt32LE(0, 72);
  for (let i = 0; i < 109; i++) out.writeUInt32LE(i < fatSectors ? i : FREESECT, 76 + i * 4);

  const fat = new Uint32Array(fatSectors * 128).fill(FREESECT);
  for (let i = 0; i < fatSectors; i++) fat[i] = FATSECT;
  let curSec = fatSectors;
  function allocChain(count) {
    const start = curSec;
    for (let i = 0; i < count; i++) {
      fat[curSec] = i === count - 1 ? ENDOFCHAIN : curSec + 1;
      curSec++;
    }
    return start;
  }
  const dirStart = allocChain(dirSectors);
  const starts = streamSectors.map((cnt) => allocChain(cnt));

  Buffer.from(fat.buffer).copy(out, SECTOR);

  function writeDir(idx, name, type, start, size, child) {
    const off = SECTOR + dirStart * SECTOR + idx * 128;
    const nb = Buffer.from(name, 'utf16le');
    nb.copy(out, off);
    out.writeUInt16LE(nb.length + 2, off + 64);
    out.writeUInt8(type, off + 66);
    out.writeUInt8(1, off + 67);
    out.writeUInt32LE(FREESECT, off + 68);
    out.writeUInt32LE(FREESECT, off + 72);
    out.writeUInt32LE(child, off + 76);
    out.writeUInt32LE(start, off + 116);
    out.writeUInt32LE(size, off + 120);
  }
  writeDir(0, 'Root Entry', 5, ENDOFCHAIN, 0, names.length ? 1 : FREESECT);
  names.forEach((n, i) => {
    writeDir(i + 1, n, 2, starts[i], entryBuffers[i].length, FREESECT);
    entryBuffers[i].copy(out, SECTOR + starts[i] * SECTOR);
  });
  return new Uint8Array(out);
}

function biffRec(id, payload) {
  const b = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || []);
  return Buffer.concat([u16le(id), u16le(b.length), b]);
}

function biffStr(str, wide, lenBytes = 2) {
  const chars = wide ? Buffer.from(str, 'utf16le') : Buffer.from(str, 'latin1');
  const lenBuf = lenBytes === 1 ? Buffer.from([str.length]) : u16le(str.length);
  return Buffer.concat([lenBuf, Buffer.from([wide ? 1 : 0]), chars]);
}

function biffRkInt(n) {
  return u32le(((n << 2) | 0x02) >>> 0);
}

function biffRkInt100(n) {
  return u32le(((n << 2) | 0x03) >>> 0);
}

/* ==================== XLSX tests ==================== */

test('xlsx: deflate, sharedStrings, rich text, rPh ignored, inlineStr, bool, err, float noise, dates (1900)', async () => {
  const xlsx = buildZip({
    '_rels/.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="/xl/workbook.xml"/>
      </Relationships>`,
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Отчёт" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
        <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>
        <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
      </Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>Товар</t></si>
        <si><r><t>Строка 1</t></r><r><t>_x000A_Строка 2</t></r><rPh sb="0" eb="1"><t>игнор</t></rPh></si>
        <si><t>Итого</t></si>
      </sst>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="2">
          <numFmt numFmtId="164" formatCode="[$-409]dd.mm.yyyy &quot;г.&quot;"/>
          <numFmt numFmtId="165" formatCode="dd.mm.yyyy hh:mm"/>
        </numFmts>
        <cellXfs count="4">
          <xf numFmtId="0"/>
          <xf numFmtId="14"/>
          <xf numFmtId="164"/>
          <xf numFmtId="165"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c r="B1" t="inlineStr"><is><t>Цена</t><rPh sb="0" eb="1"><t>шум</t></rPh></is></c>
            <c r="C1" t="inlineStr"><is><t>Дата</t></is></c>
            <c r="D1" t="inlineStr"><is><t>Флаг</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="s"><v>1</v></c>
            <c r="B2"><v>19.990000000000002</v></c>
            <c r="C2" s="1"><v>45658</v></c>
            <c r="D2" t="b"><v>1</v></c>
          </row>
          <row r="3">
            <c r="A3" t="inlineStr"><is><t>Книга</t></is></c>
            <c r="B3"><v>10.01</v></c>
            <c r="C3" s="2"><v>45659</v></c>
            <c r="D3" t="e"><v>#N/A</v></c>
          </row>
          <row r="4">
            <c r="A4" t="s"><v>2</v></c>
            <c r="B4"><f>SUM($B$2:$B$3)</f><v>30</v></c>
            <c r="C4" s="3"><v>45658.5</v></c>
            <c r="D4"><f>VLOOKUP(A2,A2:B3,2,FALSE)</f><v>19.99</v></c>
          </row>
        </sheetData>
      </worksheet>`
  });

  const res = await SI.parseBuffer(xlsx, 'budget.xlsx');
  assert.equal(res.truncated, false);
  assert.equal(res.sheets.length, 1);
  const sh = res.sheets[0];
  assert.equal(sh.title, 'budget — Отчёт');
  assert.equal(sh.rows, 4);
  assert.equal(sh.cols, 4);
  assert.deepEqual(sh.data[0], ['Товар', 'Цена', 'Дата', 'Флаг']);
  assert.deepEqual(sh.data[1], ['Строка 1 Строка 2', '19.99', '2025-01-01', 'TRUE']);
  assert.deepEqual(sh.data[2], ['Книга', '10.01', '2025-01-02', '#N/A']);
  assert.deepEqual(sh.data[3], ['Итого', '=SUM($B$2:$B$3)', '2025-01-01 12:00', '19.99']);
});

test('xlsx: stored zip, zip64, date1904, namespaced XML, shared formulas, multi-sheet skipping empty & veryHidden', async () => {
  const files = {
    '_rels/.rels': `<r:Relationships xmlns:r="http://schemas.openxmlformats.org/package/2006/relationships">
      <r:Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
    </r:Relationships>`,
    'xl/workbook.xml': `<x:workbook xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <x:workbookPr date1904="1"/>
      <x:sheets>
        <x:sheet name="Secret" sheetId="1" state="veryHidden" r:id="rId1"/>
        <x:sheet name="Empty" sheetId="2" r:id="rId2"/>
        <x:sheet name="Data" sheetId="3" r:id="rId3"/>
        <x:sheet name="More" sheetId="4" r:id="rId4"/>
      </x:sheets>
    </x:workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
      <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
      <Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>
    </Relationships>`,
    'xl/styles.xml': `<x:styleSheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <x:cellXfs count="2"><x:xf numFmtId="0"/><x:xf numFmtId="14"/></x:cellXfs>
    </x:styleSheet>`,
    'xl/worksheets/sheet1.xml': `<x:worksheet><x:sheetData><x:row><x:c t="inlineStr"><x:is><x:t>Hidden</x:t></x:is></x:c></x:row></x:sheetData></x:worksheet>`,
    'xl/worksheets/sheet2.xml': `<x:worksheet><x:sheetData/></x:worksheet>`,
    'xl/worksheets/sheet3.xml': `<x:worksheet><x:sheetData>
      <x:row><x:c><x:v>10</x:v></x:c><x:c><x:v>5</x:v></x:c><x:c><x:f t="shared" si="0">A1+$B$1</x:f><x:v>15</x:v></x:c></x:row>
      <x:row><x:c><x:v>20</x:v></x:c><x:c s="1"><x:v>1</x:v></x:c><x:c><x:f t="shared" si="0"/><x:v>25</x:v></x:c></x:row>
      <x:row><x:c><x:f>Sheet2!A1+1</x:f><x:v>42</x:v></x:c><x:c t="d"><x:v>2025-05-10T00:00:00Z</x:v></x:c></x:row>
    </x:sheetData></x:worksheet>`,
    'xl/worksheets/sheet4.xml': `<x:worksheet><x:sheetData>
      <x:row r="1"><x:c r="A1" t="str"><x:f t="array">A1:A2</x:f><x:v>cached-arr</x:v></x:c></x:row>
    </x:sheetData></x:worksheet>`
  };

  for (const opts of [{ store: true }, { zip64: true }]) {
    const res = await SI.parseBuffer(buildZip(files, opts), 'multi.xlsx');
    assert.equal(res.sheets.length, 2);
    assert.equal(res.sheets[0].title, 'multi — Data');
    assert.equal(res.sheets[0].data[0][2], '=A1+$B$1');
    assert.equal(res.sheets[0].data[1][1], '1904-01-02');
    assert.equal(res.sheets[0].data[1][2], '=A2+$B$1');
    assert.equal(res.sheets[0].data[2][0], '42');
    assert.equal(res.sheets[0].data[2][1], '2025-05-10');
    assert.equal(res.sheets[1].title, 'multi — More');
    assert.equal(res.sheets[1].data[0][0], 'cached-arr');
  }
});

test('xlsx: oversized grid sets truncated flag and clamps to 500x26', async () => {
  const xlsx = buildZip({
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="1"><c r="A1"><v>1</v></c><c r="AA1"><v>99</v></c></row>
      <row r="501"><c r="A501"><v>100</v></c></row>
    </sheetData></worksheet>`
  });
  const res = await SI.parseBuffer(xlsx, 'big.xlsx');
  assert.equal(res.truncated, true);
  assert.equal(res.sheets[0].rows, 1);
  assert.equal(res.sheets[0].cols, 1);
  assert.equal(res.sheets[0].data[0][0], '1');
});

test('xlsx: error cases (corrupt zip, no sheets, empty sheet, encrypted OLE xlsx)', async () => {
  await assert.rejects(() => SI.parseBuffer(new Uint8Array([1, 2, 3, 4]), 'bad.xlsx'), /bad-zip/);
  const noSheets = buildZip({ 'xl/styles.xml': '<styleSheet/>' });
  await assert.rejects(() => SI.parseBuffer(noSheets, 'none.xlsx'), /no-sheets/);
  const emptyWs = buildZip({ 'xl/worksheets/sheet1.xml': '<worksheet><sheetData/></worksheet>' });
  await assert.rejects(() => SI.parseBuffer(emptyWs, 'empty.xlsx'), /sheet-empty/);
  const enc = buildCfb({ EncryptionInfo: [1, 2, 3], EncryptedPackage: [4, 5, 6] });
  await assert.rejects(() => SI.parseBuffer(enc, 'locked.xlsx'), /encrypted/);
});

/* ==================== BIFF8 .xls tests ==================== */

test('xls: BIFF8 CFB with SST + CONTINUE split, Cyrillic, LABEL, NUMBER, RK, MULRK, BOOLERR, FORMULA+STRING, dates', async () => {
  const longCyr = 'ПриветМир';
  const sstFirst = Buffer.concat([
    u32le(2), u32le(2),
    u16le(longCyr.length), Buffer.from([1]), Buffer.from(longCyr.slice(0, 4), 'utf16le')
  ]);
  const sstCont = Buffer.concat([
    Buffer.from([1]), Buffer.from(longCyr.slice(4), 'utf16le'),
    biffStr('abc', false, 2)
  ]);

  const globalsHead = Buffer.concat([
    biffRec(0x0809, Buffer.alloc(16)),
    biffRec(0x0042, u16le(1251)),
    biffRec(0x0022, u16le(0)),
    biffRec(0x041E, Buffer.concat([u16le(164), biffStr('dd.mm.yyyy', false, 2)])),
    biffRec(0x00E0, Buffer.concat([u16le(0), u16le(0)])),    // xf 0: General
    biffRec(0x00E0, Buffer.concat([u16le(0), u16le(164)])),  // xf 1: date
  ]);
  const bsPlaceholder = biffRec(0x0085, Buffer.concat([u32le(0), Buffer.from([0, 0]), biffStr('Лист1', true, 1)]));
  const sstRecs = Buffer.concat([biffRec(0x00FC, sstFirst), biffRec(0x003C, sstCont)]);
  const globalsEnd = biffRec(0x000A, []);
  const wsOffset = globalsHead.length + bsPlaceholder.length + sstRecs.length + globalsEnd.length;
  const bsFixed = biffRec(0x0085, Buffer.concat([u32le(wsOffset), Buffer.from([0, 0]), biffStr('Лист1', true, 1)]));

  const numBuf = Buffer.alloc(14);
  numBuf.writeUInt16LE(1, 0); numBuf.writeUInt16LE(0, 2); numBuf.writeUInt16LE(1, 4); numBuf.writeDoubleLE(45658, 6);

  const fStrRes = Buffer.alloc(14);
  fStrRes.writeUInt16LE(2, 0); fStrRes.writeUInt16LE(1, 2); fStrRes.writeUInt16LE(0, 4);
  fStrRes[6] = 0; fStrRes[12] = 0xFF; fStrRes[13] = 0xFF;

  const richLabelPayload = Buffer.concat([
    u16le(2), u16le(2), u16le(0),
    u16le(4), Buffer.from([0x08]), u16le(1), Buffer.from('Rich', 'latin1'), Buffer.alloc(4)
  ]);

  const wsStream = Buffer.concat([
    biffRec(0x0809, Buffer.alloc(16)),
    // embedded chart substream (must be ignored)
    biffRec(0x0809, Buffer.alloc(16)),
    biffRec(0x00FD, Buffer.concat([u16le(0), u16le(0), u16le(0), u32le(1)])),
    biffRec(0x000A, []),
    // real cells
    biffRec(0x00FD, Buffer.concat([u16le(0), u16le(0), u16le(0), u32le(0)])),
    biffRec(0x00FD, Buffer.concat([u16le(0), u16le(1), u16le(0), u32le(1)])),
    biffRec(0x027E, Buffer.concat([u16le(0), u16le(2), u16le(0), biffRkInt(42)])),
    biffRec(0x0203, numBuf),
    biffRec(0x00BD, Buffer.concat([u16le(1), u16le(1), u16le(0), biffRkInt100(1234), u16le(0), biffRkInt(7), u16le(2)])),
    biffRec(0x0205, Buffer.concat([u16le(2), u16le(0), u16le(0), Buffer.from([1, 0])])),
    biffRec(0x0006, fStrRes),
    biffRec(0x04BC, Buffer.alloc(2)),
    biffRec(0x0207, biffStr('ок', true, 2)),
    biffRec(0x0204, richLabelPayload),
    biffRec(0x000A, [])
  ]);

  const wb = Buffer.concat([globalsHead, bsFixed, sstRecs, globalsEnd, wsStream]);
  const xls = buildCfb({ Workbook: wb });
  const res = await SI.parseBuffer(xls, 'legacy.xls');
  assert.equal(res.sheets.length, 1);
  assert.equal(res.sheets[0].title, 'legacy');
  assert.deepEqual(res.sheets[0].data[0], [longCyr, 'abc', '42']);
  assert.deepEqual(res.sheets[0].data[1], ['2025-01-01', '12.34', '7']);
  assert.deepEqual(res.sheets[0].data[2], ['TRUE', 'ок', 'Rich']);
});

test('xls: FILEPASS encrypted, Excel 95 Book stream, and cyclic FAT safety', async () => {
  const encWb = Buffer.concat([biffRec(0x0809, Buffer.alloc(16)), biffRec(0x002F, Buffer.alloc(8)), biffRec(0x000A, [])]);
  await assert.rejects(() => SI.parseBuffer(buildCfb({ Workbook: encWb }), 'pw.xls'), /encrypted/);

  const old95 = buildCfb({ Book: Buffer.from([1, 2, 3, 4]) });
  await assert.rejects(() => SI.parseBuffer(old95, 'old95.xls'), /xls-old/);

  // corrupt FAT to create self-loop in directory chain
  const cyclic = new Uint8Array(buildCfb({ Workbook: Buffer.from([1, 2, 3]) }));
  cyclic[512 + 4] = 1; cyclic[513 + 4] = 0; cyclic[514 + 4] = 0; cyclic[515 + 4] = 0;
  await assert.rejects(() => SI.parseBuffer(cyclic, 'loop.xls'), /no-sheets/);
});

/* ==================== SpreadsheetML XML & HTML-in-.xls tests ==================== */

test('xls: SpreadsheetML 2003 XML and HTML table fallback', async () => {
  const xml = `<?xml version="1.0"?>
    <Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
      <Worksheet ss:Name="Счета">
        <Table>
          <Row ss:Index="1">
            <Cell><Data ss:Type="String">Имя</Data></Cell>
            <Cell ss:Index="3"><Data ss:Type="Number">12.5</Data></Cell>
          </Row>
          <Row>
            <Cell><Data ss:Type="DateTime">2025-03-04T00:00:00.000</Data></Cell>
            <Cell><Data ss:Type="Boolean">1</Data></Cell>
          </Row>
        </Table>
      </Worksheet>
    </Workbook>`;
  const r1 = await SI.parseBuffer(Buffer.from(xml, 'utf8'), 'report.xls');
  assert.equal(r1.sheets[0].title, 'report — Счета');
  assert.deepEqual(r1.sheets[0].data[0], ['Имя', '', '12.5']);
  assert.deepEqual(r1.sheets[0].data[1], ['2025-03-04', 'TRUE', '']);

  const html = `<html><body><table>
    <tr><th colspan="2">Заголовок</th></tr>
    <tr><td>Раз<br>Два</td><td>&amp; 3</td></tr>
  </table></body></html>`;
  const r2 = await SI.parseBuffer(Buffer.from(html, 'utf8'), 'export.xls');
  assert.equal(r2.sheets[0].title, 'export');
  assert.deepEqual(r2.sheets[0].data[0], ['Заголовок', '']);
  assert.deepEqual(r2.sheets[0].data[1], ['Раз Два', '& 3']);
});

/* ==================== CSV / TSV tests ==================== */

test('csv/tsv: UTF-8 BOM, Windows-1251 semicolon, RFC 4180 quotes/multiline, sep=;, TSV', async () => {
  // Windows-1251 bytes for "Имя;Город\nАнна;Москва\n"
  const win1251 = new Uint8Array([
    0xC8, 0xEC, 0xFF, 0x3B, 0xC3, 0xEE, 0xF0, 0xEE, 0xE4, 0x0A,
    0xC0, 0xED, 0xED, 0xE0, 0x3B, 0xCC, 0xEE, 0xF1, 0xEA, 0xE2, 0xE0, 0x0A
  ]);
  const r1 = await SI.parseBuffer(win1251, 'people.csv');
  assert.deepEqual(r1.sheets[0].data, [['Имя', 'Город'], ['Анна', 'Москва']]);

  const quoted = '\uFEFFsep=;\r\n"A;B";"line1\r\nline2";"he said ""ok"""\r\n1;2;3\r\n';
  const r2 = await SI.parseBuffer(Buffer.from(quoted, 'utf8'), 'data.csv');
  assert.deepEqual(r2.sheets[0].data, [['A;B', 'line1 line2', 'he said "ok"'], ['1', '2', '3']]);

  const tsv = 'Col1\tCol2\n10\t20\n';
  const r3 = await SI.parseBuffer(Buffer.from(tsv, 'utf8'), 'grid.tsv');
  assert.deepEqual(r3.sheets[0].data, [['Col1', 'Col2'], ['10', '20']]);
});

/* ==================== Store + Vault round-trip ==================== */

test('vault round-trip: imported xlsx sheet persists through serialize/open', async () => {
  const xlsx = buildZip({
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="1"><c r="A1" t="inlineStr"><is><t>Item</t></is></c><c r="B1"><v>10</v></c></row>
      <row r="2"><c r="A2" t="inlineStr"><is><t>Total</t></is></c><c r="B2"><f>SUM($B$1:$B$1)</f><v>10</v></c></row>
    </sheetData></worksheet>`
  });
  const parsed = await SI.parseBuffer(xlsx, 'vault-sheet.xlsx');
  const v = await NC.vault.create('test-pass-1234', null, FAST_KDF);
  const store = new NC.store(v, 'devA');
  const sh = parsed.sheets[0];
  const created = store.createSheet({ title: sh.title, rows: sh.rows, cols: sh.cols, data: sh.data });

  const bytes = await v.serialize();
  const v2 = await NC.vault.open(bytes, 'test-pass-1234', null);
  const store2 = new NC.store(v2, 'devA');
  const loaded = store2.getSheet(created.id);
  assert.ok(loaded);
  assert.equal(loaded.title, 'vault-sheet');
  assert.equal(loaded.rows, 2);
  assert.equal(loaded.cols, 2);
  assert.deepEqual(loaded.data, [['Item', '10'], ['Total', '=SUM($B$1:$B$1)']]);
});
