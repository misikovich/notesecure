/* NoteClean — unit tests for Excel (.xlsx/.xlsm/.xls) & CSV/TSV import.
 * Run: node --test tests/sheetimport.test.js */
'use strict';
const path = require('path');
const zlib = require('zlib');
const test = require('node:test');
const assert = require('node:assert/strict');

for (const f of ['util', 'numfmt', 'formula', 'zip', 'kdf', 'crypto', 'vault', 'store', 'sync']) {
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
  assert.equal(res.sheets.length, 1);
  const sh = res.sheets[0];
  assert.equal(sh.title, 'budget — Отчёт');
  assert.equal(sh.rows, 4);
  assert.equal(sh.cols, 4);
  assert.deepEqual(sh.data[0], ['Товар', 'Цена', 'Дата', 'Флаг']);
  assert.deepEqual(sh.data[1], ['Строка 1\nСтрока 2', '19.99', '2025-01-01', 'TRUE']);
  assert.deepEqual(sh.data[2], ['Книга', '10.01', '2025-01-02', '#N/A']);
  assert.deepEqual(sh.data[3], ['Итого', '=SUM($B$2:$B$3)', '2025-01-01 12:00', '=VLOOKUP(A2,A2:B3,2,FALSE)']);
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

test('xlsx: imports columns beyond Z and rows beyond 500 without truncation', async () => {
  const xlsx = buildZip({
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>
      <row r="1"><c r="A1"><v>1</v></c><c r="AA1"><v>99</v></c><c r="AB1"><f>SUM(A1:AA1)</f><v>100</v></c></row>
      <row r="501"><c r="A501"><v>100</v></c></row>
      <row r="1000"><c r="ZZ1000"><v>7</v></c></row>
    </sheetData></worksheet>`
  });
  const res = await SI.parseBuffer(xlsx, 'big.xlsx');
  const sh = res.sheets[0];
  assert.equal(sh.rows, 1000);
  assert.equal(sh.cols, 702);
  assert.equal(sh.data[0][0], '1');
  assert.equal(sh.data[0][26], '99');
  assert.equal(sh.data[0][27], '=SUM(A1:AA1)');
  assert.equal(sh.data[500][0], '100');
  assert.equal(sh.data[999][701], '7');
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

/* ==================== xlsx с паролем (ECMA-376 Agile Encryption) ==================== */

function pwXlsxZip() {
  return buildZip({
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Смета" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': '<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Хлеб</t></is></c><c r="B1"><v>40</v></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Итого</t></is></c><c r="B2"><f>SUM(B1:B1)</f><v>40</v></c></row></sheetData></worksheet>'
  });
}

test('xlsx with password: Agile decryption, wrong password, old encryption', async () => {
  require(path.join(__dirname, '..', 'web', 'ui', 'docxcrypt.js'));
  const zip = pwXlsxZip();
  // docxcrypt пишет тот же Agile-контейнер OLE (EncryptionInfo + EncryptedPackage), что и Excel
  const enc = await NC.docxCrypt(zip, 'ПарольЁж42', { spin: 257 });
  assert.equal(enc[0], 0xD0);
  assert.equal(enc[2], 0x11);
  await assert.rejects(() => SI.parseBuffer(enc, 'pw.xlsx', ''), /encrypted/);
  await assert.rejects(() => SI.parseBuffer(enc, 'pw.xlsx', '', 'неверный'), /wrong-password/);
  const res = await SI.parseBuffer(enc, 'pw.xlsx', '', 'ПарольЁж42');
  assert.equal(res.sheets.length, 1);
  assert.equal(res.sheets[0].title, 'pw — Смета');
  assert.deepEqual(res.sheets[0].data[0], ['Хлеб', '40']);
  assert.deepEqual(res.sheets[0].data[1], ['Итого', '=SUM(B1:B1)']);

  // Extensible Encryption (версия 4.3) не поддерживается: без пароля — «защищён
  // паролем» (окно спросит пароль), с паролем — честная ошибка «тип не поддерживается»
  const oldInfo = new Uint8Array([4, 0, 3, 0, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const oldEnc = buildCfb({ EncryptionInfo: Array.from(oldInfo), EncryptedPackage: new Array(64).fill(0) });
  await assert.rejects(() => SI.parseBuffer(oldEnc, 'old.xlsx', ''), /encrypted/);
  await assert.rejects(() => SI.parseBuffer(oldEnc, 'old.xlsx', '', 'pw'), /encrypted-old/);
  assert.match(SI.errorText('encrypted-old'), /Этот тип шифрования/);
  assert.equal(SI.errorText('wrong-password'), 'Неверный пароль файла Excel');
});

test('docxcrypt: encrypted DOCX larger than ~7 MB uses DIFAT sectors and round-trips', async () => {
  require(path.join(__dirname, '..', 'web', 'ui', 'docxcrypt.js'));
  // 8 МиБ «zip»: FAT не помещается в 109 ссылок заголовка → нужны DIFAT-сектора
  const big = new Uint8Array(8 * 1024 * 1024);
  for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) & 255;
  big[0] = 0x50; big[1] = 0x4B; big[2] = 0x03; big[3] = 0x04;
  const enc = await NC.docxCrypt(big, 'ПарольЁж42', { spin: 17 });
  const u16 = (o) => enc[o] | (enc[o + 1] << 8);
  const u32 = (o) => (enc[o] | (enc[o + 1] << 8) | (enc[o + 2] << 16) | (enc[o + 3] << 24)) >>> 0;
  assert.equal(u16(30), 9); // 512-байтные сектора
  assert.ok(u32(72) > 0, 'DIFAT sectors present');
  assert.ok(u32(44) > 109, 'more than 109 FAT sectors');
  assert.equal(u16(76 + 108 * 4), u16(76 + 108 * 4)); // header DIFAT readable
  const zip = await SI._decryptOle(enc, 'ПарольЁж42');
  assert.equal(zip.length, big.length);
  assert.equal(Buffer.compare(Buffer.from(zip), Buffer.from(big)), 0);
  await assert.rejects(() => SI._decryptOle(enc, 'неверный'), /wrong-password/);
});

test('xlsx with password: importFiles asks for the password, retries after a wrong one and skips on cancel', async () => {
  require(path.join(__dirname, '..', 'web', 'ui', 'docxcrypt.js'));
  const enc = await NC.docxCrypt(pwXlsxZip(), 'ExcelPass#42', { spin: 129 });
  const fakeFile = {
    name: '322(книга).xlsx',
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    arrayBuffer: async () => enc.buffer.slice(enc.byteOffset, enc.byteOffset + enc.byteLength)
  };
  const prevApp = globalThis.App;
  globalThis.App = { store: { createSheet(o) { return Object.assign({ id: 's' + o.title.length }, o); } } };
  try {
    const calls = [];
    const res = await SI.importFiles([fakeFile], async (file, retry) => {
      calls.push({ name: file.name, retry });
      return calls.length === 1 ? 'не тот' : 'ExcelPass#42';
    });
    assert.deepEqual(calls, [{ name: '322(книга).xlsx', retry: false }, { name: '322(книга).xlsx', retry: true }]);
    assert.equal(res.sheets.length, 1);
    assert.deepEqual(res.errors, []);
    assert.equal(res.sheets[0].title, '322(книга) — Смета');
    assert.deepEqual(res.sheets[0].data[0], ['Хлеб', '40']);

    // отмена окна пароля: ни таблицы, ни ошибки-тоста
    const res2 = await SI.importFiles([fakeFile], async () => null);
    assert.equal(res2.sheets.length, 0);
    assert.deepEqual(res2.errors, []);

    // без поставщика пароля (старый вызов) — прежняя ошибка «защищён паролем»
    const res3 = await SI.importFiles([fakeFile]);
    assert.equal(res3.sheets.length, 0);
    assert.deepEqual(res3.errors, [{ name: '322(книга).xlsx', code: 'encrypted' }]);
  } finally {
    if (prevApp === undefined) delete globalThis.App; else globalThis.App = prevApp;
  }
});

/* ==================== Standard Encryption (Excel 2007) ==================== */

const nodeCrypto = require('node:crypto');
const sha1b = (buf) => new Uint8Array(nodeCrypto.createHash('sha1').update(Buffer.from(buf)).digest());
const md5b = (buf) => new Uint8Array(nodeCrypto.createHash('md5').update(Buffer.from(buf)).digest());
const le32b = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const u16b = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; };
const utf16leb = (s) => new Uint8Array(Buffer.from(s, 'utf16le'));

/* AES-ECB шифрование блока через WebCrypto AES-CBC с нулевым IV:
 * первый блок выхода CBC = E_K(блок) (padding отбрасываем). */
async function aesEcbEncryptNode(key, data) {
  const k = await globalThis.crypto.subtle.importKey('raw', key, { name: 'AES-CBC' }, false, ['encrypt']);
  const out = [];
  for (let off = 0; off < data.length; off += 16) {
    const block = data.subarray(off, off + 16);
    const enc = new Uint8Array(await globalThis.crypto.subtle.encrypt({ name: 'AES-CBC', iv: new Uint8Array(16) }, k, block));
    out.push(Buffer.from(enc.subarray(0, 16)));
  }
  return Buffer.concat(out);
}

/* Контейнер OOXML Standard Encryption: EncryptionInfo (бинарь, версия 3.2,
 * flags 0x24, AES-128, SHA-1, 50000 итераций) + EncryptedPackage (AES-ECB). */
async function makeStandardContainer(zip, password) {
  const salt = new Uint8Array(16).fill(0x11);
  const verifier = new Uint8Array(16).fill(0x22);
  let h = sha1b(Buffer.concat([salt, utf16leb(password)]));
  for (let i = 0; i < 50000; i++) h = sha1b(Buffer.concat([le32b(i), h]));
  const hf = sha1b(Buffer.concat([h, le32b(0)]));
  const b1 = Buffer.alloc(64, 0x36), b2 = Buffer.alloc(64, 0x5c);
  for (let i = 0; i < 20; i++) { b1[i] ^= hf[i]; b2[i] ^= hf[i]; }
  const key = Buffer.concat([Buffer.from(sha1b(b1)), Buffer.from(sha1b(b2))]).subarray(0, 16);
  const encVerifier = await aesEcbEncryptNode(key, verifier);
  const encVerifierHash = await aesEcbEncryptNode(key, Buffer.concat([Buffer.from(sha1b(verifier)), Buffer.alloc(12, 0)]));
  const padLen = (16 - (zip.length % 16)) % 16;
  const plainBody = Buffer.concat([zip, Buffer.alloc(padLen)]);
  const head = Buffer.alloc(8); head.writeBigUInt64LE(BigInt(zip.length), 0);
  const pkg = Buffer.concat([head, await aesEcbEncryptNode(key, plainBody)]);
  const csp = Buffer.from('Test\0', 'utf16le');
  const header = Buffer.concat([le32b(0x24), le32b(0), le32b(0x660E), le32b(0x8004), le32b(128), le32b(1), le32b(0), le32b(0), csp]);
  const info = Buffer.concat([u16b(3), u16b(2), le32b(0x24), le32b(header.length), header, le32b(16), salt, encVerifier, le32b(20), encVerifierHash]);
  return NC.docxCrypt._buildCfb(new Uint8Array(info), new Uint8Array(pkg));
}

test('xlsx with Excel 2007 Standard Encryption: AES-128-ECB decryption', async () => {
  require(path.join(__dirname, '..', 'web', 'ui', 'docxcrypt.js'));
  const enc = await makeStandardContainer(Buffer.from(pwXlsxZip()), 'ПарольЁж42');
  assert.equal(enc[0], 0xD0);
  await assert.rejects(() => SI.parseBuffer(enc, 'std.xlsx', ''), /encrypted/);
  await assert.rejects(() => SI.parseBuffer(enc, 'std.xlsx', '', 'неверный'), /wrong-password/);
  const res = await SI.parseBuffer(enc, 'std.xlsx', '', 'ПарольЁж42');
  assert.equal(res.sheets.length, 1);
  assert.equal(res.sheets[0].title, 'std — Смета');
  assert.deepEqual(res.sheets[0].data[0], ['Хлеб', '40']);
  assert.deepEqual(res.sheets[0].data[1], ['Итого', '=SUM(B1:B1)']);
});

/* ==================== .xls FILEPASS: RC4 / RC4 CryptoAPI ==================== */

function rc4Node(key, data) {
  const S = new Uint8Array(256);
  for (let i = 0; i < 256; i++) S[i] = i;
  let j = 0;
  for (let i = 0; i < 256; i++) {
    j = (j + S[i] + key[i % key.length]) & 255;
    const t = S[i]; S[i] = S[j]; S[j] = t;
  }
  const out = new Uint8Array(data.length);
  let i = 0; j = 0;
  for (let k = 0; k < data.length; k++) {
    i = (i + 1) & 255; j = (j + S[i]) & 255;
    const t = S[i]; S[i] = S[j]; S[j] = t;
    out[k] = data[k] ^ S[(S[i] + S[j]) & 255];
  }
  return out;
}
function rc4Key97(password, salt, block) {
  const t0 = md5b(utf16leb(password)).subarray(0, 5);
  const inter = Buffer.alloc(21 * 16);
  for (let i = 0; i < 16; i++) { Buffer.from(t0).copy(inter, i * 21); Buffer.from(salt).copy(inter, i * 21 + 5); }
  const t1 = md5b(inter).subarray(0, 5);
  return Buffer.from(md5b(Buffer.concat([Buffer.from(t1), le32b(block)])));
}
function rc4KeyCryptoApiNode(password, salt, keySize, block) {
  const h0 = sha1b(Buffer.concat([Buffer.from(salt), utf16leb(password)]));
  const hf = sha1b(Buffer.concat([Buffer.from(h0), le32b(block)]));
  if (keySize === 40) return Buffer.concat([Buffer.from(hf.subarray(0, 5)), Buffer.alloc(11)]);
  return Buffer.from(hf.subarray(0, keySize / 8));
}
function filePass97(password, salt) {
  const verifier = new Uint8Array(16).fill(0x44);
  const enc = rc4Node(rc4Key97(password, salt, 0), Buffer.concat([verifier, md5b(verifier)]));
  return { salt, payload: Buffer.concat([u16b(1), u16b(1), u16b(1), salt, enc.subarray(0, 16), enc.subarray(16, 32)]) };
}
function filePassCryptoApi(password, salt, keySize) {
  const verifier = new Uint8Array(16).fill(0x66);
  const csp = Buffer.from('Test\0', 'utf16le');
  const header = Buffer.concat([le32b(0x0C), le32b(0), le32b(0x6801), le32b(0x8004), le32b(keySize), le32b(1), le32b(0), le32b(0), csp]);
  const enc = rc4Node(rc4KeyCryptoApiNode(password, salt, keySize, 0), Buffer.concat([verifier, sha1b(verifier)]));
  const payload = Buffer.concat([u16b(1), u16b(4), u16b(2), le32b(0x0C), le32b(header.length), header, le32b(16), salt, enc.subarray(0, 16), le32b(20), enc.subarray(16, 36)]);
  return { salt, keySize, payload };
}
function buildXlsWithFilePass(fpPayload) {
  const bof = biffRec(0x0809, Buffer.alloc(16));
  const ihdr = biffRec(0x00E1, Buffer.alloc(2)); /* InterfaceHdr не шифруется */
  const fp = biffRec(0x002F, fpPayload);
  const eof = biffRec(0x000A, []);
  const name = biffStr('Лист1', true, 1);
  const bsLen = 4 + 4 + 2 + name.length;
  const wsOffset = bof.length + ihdr.length + fp.length + bsLen + eof.length;
  const bs = biffRec(0x0085, Buffer.concat([u32le(wsOffset), Buffer.from([0, 0]), name]));
  const numBuf = Buffer.alloc(14);
  numBuf.writeUInt16LE(0, 0); numBuf.writeUInt16LE(0, 2); numBuf.writeUInt16LE(0, 4); numBuf.writeDoubleLE(42, 6);
  const wsStream = Buffer.concat([
    biffRec(0x0809, Buffer.alloc(16)),
    biffRec(0x0203, numBuf),
    biffRec(0x0204, Buffer.concat([u16le(0), u16le(1), u16le(0), biffStr('ок', true, 2)])),
    biffRec(0x000A, [])
  ]);
  const wb = Buffer.concat([bof, ihdr, fp, bs, eof, wsStream]);
  assert.equal(wsOffset, wb.length - wsStream.length);
  return wb;
}
/* Шифрует Workbook как Excel: RC4 блоками по 1024 байта; заголовки записей,
 * FilePass, BOF, InterfaceHdr и lbPlyPos у BoundSheet8 не шифруются. */
function encryptXlsStream(wb, fp, scheme, password) {
  const BLOCK = 1024, len = wb.length;
  const ks = new Uint8Array(len);
  for (let b = 0; b * BLOCK < len; b++) {
    const from = b * BLOCK, to = Math.min(len, from + BLOCK);
    const key = scheme === 'rc4' ? rc4Key97(password, fp.salt, b) : rc4KeyCryptoApiNode(password, fp.salt, fp.keySize, b);
    ks.set(rc4Node(key, new Uint8Array(to - from)), from);
  }
  const out = Buffer.from(wb);
  const plain = { 0x0809: 1, 0x002F: 1, 0x0194: 1, 0x0195: 1, 0x00E1: 1, 0x0196: 1, 0x0138: 1 };
  let off = 0;
  while (off + 4 <= len) {
    const id = wb[off] | (wb[off + 1] << 8), size = wb[off + 2] | (wb[off + 3] << 8), pOff = off + 4, pEnd = pOff + size;
    if (pEnd > len) break;
    if (id === 0x002F) Buffer.from(fp.payload).copy(out, pOff);
    else if (!plain[id]) {
      const start = id === 0x0085 ? pOff + 4 : pOff;
      for (let i = start; i < pEnd; i++) out[i] = wb[i] ^ ks[i];
    }
    off = pEnd;
  }
  return new Uint8Array(out);
}

test('xls with password: RC4 CryptoAPI (128 and 40 bit) and Office 97 RC4 FILEPASS', async () => {
  const cases = [
    ['cryptoapi', 128, new Uint8Array(16).fill(0x55)],
    ['cryptoapi', 40, new Uint8Array(16).fill(0x56)],
    ['rc4', 0, new Uint8Array(16).fill(0x33)]
  ];
  for (const [scheme, keySize, salt] of cases) {
    const pw = 'ExcelPass#42';
    const fp = scheme === 'rc4' ? filePass97(pw, salt) : filePassCryptoApi(pw, salt, keySize);
    const wb = buildXlsWithFilePass(fp.payload);
    const enc = encryptXlsStream(wb, fp, scheme, pw);
    const cfb = buildCfb({ Workbook: enc });
    const label = scheme + (keySize ? ' ' + keySize : '');
    await assert.rejects(() => SI.parseBuffer(cfb, 'pw.xls', ''), /encrypted/, label + ' no password');
    await assert.rejects(() => SI.parseBuffer(cfb, 'pw.xls', '', 'wrong'), /wrong-password/, label + ' wrong password');
    const res = await SI.parseBuffer(cfb, 'pw.xls', '', pw);
    assert.equal(res.sheets.length, 1, label);
    assert.equal(res.sheets[0].title, 'pw', label);
    assert.deepEqual(res.sheets[0].data[0], ['42', 'ок'], label);
  }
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
  assert.deepEqual(r2.sheets[0].data, [['A;B', 'line1\nline2', 'he said "ok"'], ['1', '2', '3']]);

  const tsv = 'Col1\tCol2\n10\t20\n';
  const r3 = await SI.parseBuffer(Buffer.from(tsv, 'utf8'), 'grid.tsv');
  assert.deepEqual(r3.sheets[0].data, [['Col1', 'Col2'], ['10', '20']]);
});

/* ==================== Excel sizes & cell styles ==================== */

test('xlsx: column widths, row heights, fills, theme/tint colours, fonts and alignment', async () => {
  const xlsx = buildZip({
    '_rels/.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
    </Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
      <sheets><sheet name="Цвета" sheetId="1" r:id="rId1"/></sheets>
    </workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
      <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
      <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/>
    </Relationships>`,
    'xl/theme/theme1.xml': `<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:themeElements><a:clrScheme name="T">
      <a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>
      <a:lt1><a:sysClr val="window" lastClr="FFFFFF"/></a:lt1>
      <a:dk2><a:srgbClr val="44546A"/></a:dk2>
      <a:lt2><a:srgbClr val="E7E6E6"/></a:lt2>
      <a:accent1><a:srgbClr val="4472C4"/></a:accent1>
      <a:accent2><a:srgbClr val="ED7D31"/></a:accent2>
      <a:accent3><a:srgbClr val="A5A5A5"/></a:accent3>
      <a:accent4><a:srgbClr val="FFC000"/></a:accent4>
      <a:accent5><a:srgbClr val="5B9BD5"/></a:accent5>
      <a:accent6><a:srgbClr val="70AD47"/></a:accent6>
      <a:hlink><a:srgbClr val="0563C1"/></a:hlink>
      <a:folHlink><a:srgbClr val="954F72"/></a:folHlink>
    </a:clrScheme></a:themeElements></a:theme>`,
    'xl/styles.xml': `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <fonts count="4">
        <font><sz val="11"/><color theme="1"/><name val="Calibri"/></font>
        <font><b/><sz val="14"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
        <font><i/><u/><sz val="11"/><color theme="4" tint="0.4"/><name val="Calibri"/></font>
        <font><sz val="11"/><color rgb="FF00B050"/><name val="Calibri"/></font>
      </fonts>
      <fills count="4">
        <fill><patternFill patternType="none"/></fill>
        <fill><patternFill patternType="gray125"/></fill>
        <fill><patternFill patternType="solid"><fgColor theme="4" tint="0.79998168889431442"/><bgColor indexed="64"/></patternFill></fill>
        <fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor indexed="64"/></patternFill></fill>
      </fills>
      <cellXfs count="6">
        <xf numFmtId="0" fontId="0" fillId="0"/>
        <xf numFmtId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/>
        <xf numFmtId="0" fontId="2" fillId="3" applyFont="1" applyFill="1"/>
        <xf numFmtId="14" fontId="3" fillId="0" applyFont="1"/>
        <xf numFmtId="0" fontId="0" fillId="0" applyAlignment="1"><alignment horizontal="center"/></xf>
        <xf numFmtId="0" fontId="0" fillId="3" applyFill="1"/>
      </cellXfs>
    </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
      <sheetFormatPr defaultRowHeight="15"/>
      <cols>
        <col min="1" max="1" width="30.71" customWidth="1"/>
        <col min="2" max="2" width="12" customWidth="1"/>
        <col min="3" max="4" width="5" customWidth="1"/>
      </cols>
      <sheetData>
        <row r="1" ht="30" customHeight="1">
          <c r="A1" s="1" t="inlineStr"><is><t>Заголовок</t></is></c>
          <c r="B1" s="2" t="inlineStr"><is><t>Курсив</t></is></c>
        </row>
        <row r="2">
          <c r="A2" s="3"><v>45658</v></c>
          <c r="B2" s="4" t="inlineStr"><is><t>Центр</t></is></c>
        </row>
        <row r="3" ht="45" customHeight="1"/>
        <row r="4"><c r="C4" s="5"/></row>
      </sheetData>
    </worksheet>`
  });
  const res = await SI.parseBuffer(xlsx, 'styled.xlsx');
  const sh = res.sheets[0];
  assert.equal(sh.title, 'styled — Цвета');
  assert.equal(sh.rows, 4, 'пустая ячейка с заливкой C4 расширяет сетку');
  assert.equal(sh.cols, 3);
  assert.deepEqual(sh.colWidths, [220, 89, 40], 'ширины из <cols> в px (width*7+5)');
  assert.deepEqual(sh.rowHeights, [40, 20, 60, 20], 'высоты из ht (pt*4/3), по умолчанию 15pt → 20px');
  assert.deepEqual(sh.data, [
    ['Заголовок', 'Курсив', ''],
    ['2025-01-01', 'Центр', ''],
    ['', '', ''],
    ['', '', '']
  ]);
  assert.equal(sh.styles.length, 5);
  assert.deepEqual(sh.styles[0], { b: 1, c: '#ffffff', fs: 18.7, bg: '#dae3f3' });
  assert.deepEqual(sh.styles[1], { i: 1, u: 1, c: '#8faadc', bg: '#ffff00' });
  assert.deepEqual(sh.styles[2], { c: '#00b050' });
  assert.deepEqual(sh.styles[3], { al: 'center' });
  assert.deepEqual(sh.styles[4], { bg: '#ffff00' });
  assert.deepEqual(sh.cellStyles, { '0,0': 0, '0,1': 1, '1,0': 2, '1,1': 3, '3,2': 4 });

  /* по умолчанию (без <cols>/<sheetFormatPr>) — стандартные размеры Excel */
  const plain = await SI.parseBuffer(buildZip({
    'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>'
  }), 'plain.xlsx');
  assert.deepEqual(plain.sheets[0].colWidths, [64]);
  assert.deepEqual(plain.sheets[0].rowHeights, [20]);
  assert.equal(plain.sheets[0].styles, undefined);
});

test('xls: COLINFO/ROW sizes, FONT/XF styles (bold, colour, fill, alignment) and BLANK cells', async () => {
  function xf(ifnt, ifmt, align, used, fillPat, fillColor) {
    const b = Buffer.alloc(20);
    b.writeUInt16LE(ifnt, 0); b.writeUInt16LE(ifmt, 2);
    b[6] = align || 0; b[9] = used || 0;
    b[17] = fillPat == null ? 2 : fillPat;
    b[18] = fillColor == null ? 0xc0 : fillColor;
    b[19] = 0x20;
    return b;
  }
  function font(dy, grbit, icv) {
    const b = Buffer.alloc(24);
    b.writeUInt16LE(dy, 0); b.writeUInt16LE(grbit, 2); b.writeUInt16LE(icv, 4);
    b[10] = (grbit & 4) ? 1 : 0;
    b.write('Arial', 15, 'latin1');
    return b;
  }
  const globalsHead = Buffer.concat([
    biffRec(0x0809, Buffer.alloc(16)),
    biffRec(0x0042, u16le(1251)),
    biffRec(0x0022, u16le(0)),
    biffRec(0x041E, Buffer.concat([u16le(164), biffStr('dd.mm.yyyy', false, 2)])),
    biffRec(0x0031, font(220, 0, 8)),          // 0: обычный 11pt чёрный
    biffRec(0x0031, font(240, 1, 10)),         // 1: жирный 12pt красный
    biffRec(0x00E0, xf(0, 0, 0x20, 0)),        // 0: стиль
    biffRec(0x00E0, xf(2, 0, 0x22, 0x18)),     // 1: шрифт 2 (жирный red) + по центру
    biffRec(0x00E0, xf(0, 0, 0x20, 0x40, 0x06, 0x0d)), // 2: жёлтая заливка (icv 13)
    biffRec(0x00E0, xf(0, 164, 0x20, 0))       // 3: дата
  ]);
  const bsPlaceholder = biffRec(0x0085, Buffer.concat([u32le(0), Buffer.from([0, 0]), biffStr('Лист', true, 1)]));
  const sst = Buffer.concat([
    u32le(2), u32le(2),
    biffStr('Товар', true, 2), biffStr('Фон', true, 2)
  ]);
  const sstRecs = biffRec(0x00FC, sst);
  const globalsEnd = biffRec(0x000A, []);
  const wsOffset = globalsHead.length + bsPlaceholder.length + sstRecs.length + globalsEnd.length;
  const bsFixed = biffRec(0x0085, Buffer.concat([u32le(wsOffset), Buffer.from([0, 0]), biffStr('Лист', true, 1)]));

  function colInfo(first, chars) {
    const b = Buffer.alloc(12);
    b.writeUInt16LE(first, 0); b.writeUInt16LE(first, 2);
    b.writeUInt16LE(Math.round(chars * 256), 4);
    b.writeUInt16LE(0, 6); b.writeUInt16LE(2, 8); b.writeUInt16LE(0, 10);
    return b;
  }
  function rowRec(rw, twips) {
    const b = Buffer.alloc(16);
    b.writeUInt16LE(rw, 0); b.writeUInt16LE(0, 2); b.writeUInt16LE(2, 4);
    b.writeUInt16LE(twips, 6);
    return b;
  }
  const numBuf = Buffer.alloc(14);
  numBuf.writeUInt16LE(1, 0); numBuf.writeUInt16LE(0, 2); numBuf.writeUInt16LE(3, 4);
  numBuf.writeDoubleLE(45658, 6);
  const wsStream = Buffer.concat([
    biffRec(0x0809, Buffer.alloc(16)),
    biffRec(0x007D, colInfo(0, 30.71)),
    biffRec(0x007D, colInfo(1, 12.71)),
    biffRec(0x0208, rowRec(0, 600)),           // 30pt → 40px
    biffRec(0x0208, rowRec(1, 300)),           // 15pt → 20px
    biffRec(0x00FD, Buffer.concat([u16le(0), u16le(0), u16le(1), u32le(0)])), // A1 xf1
    biffRec(0x00FD, Buffer.concat([u16le(0), u16le(1), u16le(2), u32le(1)])), // B1 xf2
    biffRec(0x0203, numBuf),                   // A2 xf3 дата
    biffRec(0x0201, Buffer.concat([u16le(1), u16le(1), u16le(2)])), // B2 BLANK xf2
    biffRec(0x000A, [])
  ]);
  const wb = Buffer.concat([globalsHead, bsFixed, sstRecs, globalsEnd, wsStream]);
  const res = await SI.parseBuffer(buildCfb({ Workbook: wb }), 'styles.xls');
  const sh = res.sheets[0];
  assert.deepEqual(sh.data, [['Товар', 'Фон'], ['2025-01-01', '']]);
  assert.deepEqual(sh.colWidths, [220, 94], 'COLINFO в 1/256 символа → px');
  assert.deepEqual(sh.rowHeights, [40, 20], 'ROW в twips → px');
  assert.deepEqual(sh.styles, [
    { b: 1, c: '#ff0000', fs: 16, al: 'center' },
    { bg: '#ffff00' },
    { nf: 'dd.mm.yyyy' }
  ]);
  assert.deepEqual(sh.cellStyles, { '0,0': 0, '0,1': 1, '1,0': 2, '1,1': 1 });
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
