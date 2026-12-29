/* NoteClean — unit tests for note import (TXT / Markdown / DOCX, в том числе
 * запароленный DOCX: OLE/CFB + Agile/Standard Encryption).
 * Run: node --test tests/noteimport.test.js */
'use strict';
const path = require('path');
const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');

for (const f of ['util', 'kdf', 'crypto', 'vault', 'store', 'sync']) {
  require(path.join(__dirname, '..', 'web', 'core', f + '.js'));
}
require(path.join(__dirname, '..', 'web', 'ui', 'noteimport.js'));
require(path.join(__dirname, '..', 'web', 'ui', 'sheetimport.js'));
require(path.join(__dirname, '..', 'web', 'ui', 'docxcrypt.js'));

const NC = globalThis.NC;
const NI = NC.noteImport;

/* ==================== ZIP/DOCX builders ==================== */
function makeZip(files) {
  const locals = [], cds = [];
  let off = 0;
  const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
  for (const [name, content] of Object.entries(files)) {
    const nb = Buffer.from(name, 'utf8');
    const data = Buffer.from(content, 'utf8');
    const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), nb, data]);
    locals.push(local);
    cds.push(Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(data.length), u32(data.length), u16(nb.length), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(off), nb]));
    off += local.length;
  }
  const cd = Buffer.concat(cds);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(cds.length), u16(cds.length),
    u32(cd.length), u32(off), u16(0)]);
  return new Uint8Array(Buffer.concat([...locals, cd, eocd]));
}

function docxZip(title, body) {
  const para = (t) => '<w:p><w:r><w:t xml:space="preserve">' + t + '</w:t></w:r></w:p>';
  const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    para(title) + para(body) + '</w:body></w:document>';
  return makeZip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    'word/document.xml': xml
  });
}

/* OLE/CFB с произвольными потоками (например, старый .doc без шифрования OOXML) */
function buildCfbStreams(streams) {
  const SECTOR = 512;
  const FREESECT = 0xFFFFFFFF, ENDOFCHAIN = 0xFFFFFFFE, FATSECT = 0xFFFFFFFD;
  const names = Object.keys(streams);
  const entryBuffers = names.map((n) => Buffer.from(streams[n]));
  const streamSectors = entryBuffers.map((b) => Math.max(1, Math.ceil(b.length / SECTOR)));
  const totalStreamSectors = streamSectors.reduce((s, n) => s + n, 0);
  const dirSectors = Math.ceil((1 + names.length) / 4);
  const fatSectors = Math.ceil((dirSectors + totalStreamSectors + 1) / 128);
  const totalSectors = fatSectors + dirSectors + totalStreamSectors;
  const out = Buffer.alloc(SECTOR + totalSectors * SECTOR, 0);
  Buffer.from([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]).copy(out, 0);
  out.writeUInt16LE(0x003E, 24); out.writeUInt16LE(3, 26); out.writeUInt16LE(0xFFFE, 28);
  out.writeUInt16LE(9, 30); out.writeUInt16LE(6, 32);
  out.writeUInt32LE(fatSectors, 44); out.writeUInt32LE(fatSectors, 48);
  out.writeUInt32LE(4096, 56); out.writeUInt32LE(ENDOFCHAIN, 60);
  out.writeUInt32LE(0, 64); out.writeUInt32LE(ENDOFCHAIN, 68); out.writeUInt32LE(0, 72);
  for (let i = 0; i < 109; i++) out.writeUInt32LE(i < fatSectors ? i : FREESECT, 76 + i * 4);
  const fat = new Uint32Array(fatSectors * 128).fill(FREESECT);
  for (let i = 0; i < fatSectors; i++) fat[i] = FATSECT;
  let curSec = fatSectors;
  function allocChain(count) {
    const start = curSec;
    for (let i = 0; i < count; i++) { fat[curSec] = i === count - 1 ? ENDOFCHAIN : curSec + 1; curSec++; }
    return start;
  }
  const dirStart = allocChain(dirSectors);
  const starts = streamSectors.map((cnt) => allocChain(cnt));
  Buffer.from(fat.buffer).copy(out, SECTOR);
  function writeDir(idx, name, type, start, size, child) {
    const off = SECTOR + dirStart * SECTOR + idx * 128;
    const nb = Buffer.from(name, 'utf16le');
    nb.copy(out, off);
    out.writeUInt16LE(nb.length + 2, off + 64); out.writeUInt8(type, off + 66); out.writeUInt8(1, off + 67);
    out.writeUInt32LE(FREESECT, off + 68); out.writeUInt32LE(FREESECT, off + 72);
    out.writeUInt32LE(child, off + 76); out.writeUInt32LE(start, off + 116); out.writeUInt32LE(size, off + 120);
  }
  writeDir(0, 'Root Entry', 5, ENDOFCHAIN, 0, names.length ? 1 : FREESECT);
  names.forEach((n, i) => {
    writeDir(i + 1, n, 2, starts[i], entryBuffers[i].length, FREESECT);
    entryBuffers[i].copy(out, SECTOR + starts[i] * SECTOR);
  });
  return new Uint8Array(out);
}

function fakeFile(name, bytes, type) {
  return {
    name,
    type: type || '',
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  };
}

/* ==================== Standard Encryption (Word/Excel 2007) ==================== */
const sha1b = (buf) => new Uint8Array(crypto.createHash('sha1').update(Buffer.from(buf)).digest());
const le32b = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0, 0); return b; };
const u16b = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n & 0xFFFF, 0); return b; };
const utf16leb = (s) => new Uint8Array(Buffer.from(s, 'utf16le'));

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
  const header = Buffer.concat([le32b(0x24), le32b(0), le32b(0x660E), le32b(0x8004), le32b(128),
    le32b(1), le32b(0), le32b(0), csp]);
  const info = Buffer.concat([u16b(3), u16b(2), le32b(0x24), le32b(header.length), header,
    le32b(16), salt, encVerifier, le32b(20), encVerifierHash]);
  return NC.docxCrypt._buildCfb(new Uint8Array(info), new Uint8Array(pkg));
}

/* ==================== tests ==================== */

test('noteimport: plain DOCX and TXT import as before', async () => {
  const docx = docxZip('Заголовок заметки', 'Текст &amp; ещё');
  const res = await NI.parseFile(fakeFile('plain.docx', docx));
  assert.equal(res.title, 'Заголовок заметки');
  assert.equal(res.body, 'Текст & ещё');

  const txt = new Uint8Array(Buffer.from('Первая строка\nвторая строка', 'utf8'));
  const t = await NI.parseFile(fakeFile('note.txt', txt, 'text/plain'));
  assert.deepEqual(t, { title: 'Первая строка', body: 'вторая строка' });

  // битый ZIP (не DOCX) — прежняя ошибка bad-zip
  await assert.rejects(() => NI.parseFile(fakeFile('x.docx', new Uint8Array([1, 2, 3, 4]))), /bad-zip/);
});

test('noteimport: Agile-encrypted DOCX decrypts with the password, wrong password is reported', async () => {
  const zip = docxZip('Секретный заголовок', 'Текст под паролем');
  const enc = await NC.docxCrypt(zip, 'ПарольЁж42', { spin: 257 });
  assert.equal(enc[0], 0xD0); // OLE/CFB-контейнер
  assert.equal(NI.isCfb(enc), true);

  const file = fakeFile('секрет.docx', enc);
  await assert.rejects(() => NI.parseFile(file), /encrypted/);
  await assert.rejects(() => NI.parseFile(file, ''), /encrypted/);
  await assert.rejects(() => NI.parseFile(file, 'не тот пароль'), /wrong-password/);
  const res = await NI.parseFile(file, 'ПарольЁж42');
  assert.equal(res.title, 'Секретный заголовок');
  assert.equal(res.body, 'Текст под паролем');
});

test('noteimport: Standard Encryption (AES-128-ECB, Word/Excel 2007) DOCX decrypts too', async () => {
  const zip = docxZip('Старый Word', 'Standard Encryption');
  const enc = await makeStandardContainer(Buffer.from(zip), 'ПарольЁж42');
  assert.equal(NI.isCfb(enc), true);
  const file = fakeFile('std.docx', enc);
  await assert.rejects(() => NI.parseFile(file), /encrypted/);
  await assert.rejects(() => NI.parseFile(file, 'неверный'), /wrong-password/);
  const res = await NI.parseFile(file, 'ПарольЁж42');
  assert.deepEqual(res, { title: 'Старый Word', body: 'Standard Encryption' });
});

test('noteimport: unsupported encryption, CFB without encryption and corrupt CFB give clear codes', async () => {
  // Extensible Encryption (версия 4.3, flags 0x20) — не поддерживается
  const oldInfo = new Uint8Array([4, 0, 3, 0, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const oldEnc = NC.docxCrypt._buildCfb(oldInfo, new Uint8Array(64).fill(0));
  await assert.rejects(() => NI.parseFile(fakeFile('old.docx', oldEnc)), /encrypted/);
  await assert.rejects(() => NI.parseFile(fakeFile('old.docx', oldEnc), 'pw'), /encrypted-old/);

  // OLE без потоков EncryptionInfo/EncryptedPackage (например, старый .doc)
  const plainCfb = buildCfbStreams({ WordDocument: new Array(64).fill(7) });
  await assert.rejects(() => NI.parseFile(fakeFile('doc.docx', plainCfb), 'pw'), /bad-zip/);

  // битый CFB
  const broken = new Uint8Array(600);
  broken.set([0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1], 0);
  await assert.rejects(() => NI.parseFile(fakeFile('broken.docx', broken), 'pw'), /bad-zip/);

  assert.equal(NI.errorText('encrypted'), 'Файл защищён паролем');
  assert.equal(NI.errorText('wrong-password'), 'Неверный пароль файла');
  assert.match(NI.errorText('encrypted-old'), /шифрования Word не поддерживается/);
  assert.match(NI.errorText('bad-decrypt'), /расшифровать файл Word/);
  assert.equal(NI.errorText('bad-zip'), 'Не удалось разобрать DOCX');
});

test('noteimport: importFiles asks for the password, retries after a wrong one, skips on cancel', async () => {
  const enc = await NC.docxCrypt(docxZip('Заметка из Word', 'Тело заметки'), 'DocPass#42', { spin: 129 });
  const encFile = fakeFile('секрет.docx', enc);
  const created = [];
  const prevApp = globalThis.App;
  globalThis.App = { store: { createNote(o) { const n = Object.assign({ id: 'n' + (created.length + 1) }, o); created.push(n); return n; } } };
  try {
    /* неверный пароль → окно спрашивает ещё раз → верный пароль → заметка создана */
    const calls = [];
    const res = await NI.importFiles([encFile], {
      folder: 'private',
      getPassword: async (file, retry) => {
        calls.push({ name: file.name, retry });
        return calls.length === 1 ? 'не тот' : 'DocPass#42';
      }
    });
    assert.deepEqual(calls, [{ name: 'секрет.docx', retry: false }, { name: 'секрет.docx', retry: true }]);
    assert.equal(res.notes.length, 1);
    assert.deepEqual(res.errors, []);
    assert.equal(res.notes[0].title, 'Заметка из Word');
    assert.equal(res.notes[0].body, 'Тело заметки');
    assert.equal(res.notes[0].folder, 'private');
    assert.equal(created.length, 1);

    /* отмена окна пароля: ни заметки, ни изменений, ошибка cancelled */
    const res2 = await NI.importFiles([encFile], { getPassword: async () => null });
    assert.equal(res2.notes.length, 0);
    assert.deepEqual(res2.errors, [{ name: 'секрет.docx', code: 'cancelled' }]);
    assert.equal(created.length, 1);
    assert.equal(NI.errorText('cancelled'), 'Файл защищён паролем — импорт отменён');

    /* без поставщика пароля — ошибка encrypted, запись не создаётся */
    const res3 = await NI.importFiles([encFile], { folder: 'private' });
    assert.equal(res3.notes.length, 0);
    assert.deepEqual(res3.errors, [{ name: 'секрет.docx', code: 'encrypted' }]);
    assert.equal(created.length, 1);
  } finally {
    if (prevApp === undefined) delete globalThis.App; else globalThis.App = prevApp;
  }
});

test('noteimport: importFiles mixes encrypted, plain and bad files; bad files do not block others', async () => {
  const good = await NC.docxCrypt(docxZip('Из Word', 'секретный текст'), 'pw-1', { spin: 17 });
  const badZip = new Uint8Array([1, 2, 3, 4]);
  const plainCfb = buildCfbStreams({ WordDocument: new Array(64).fill(7) });
  const txt = new Uint8Array(Buffer.from('Простой текст\nстрока два', 'utf8'));
  const created = [];
  const prevApp = globalThis.App;
  globalThis.App = { store: { createNote(o) { const n = Object.assign({ id: 'n' + (created.length + 1) }, o); created.push(n); return n; } } };
  try {
    const asked = [];
    const res = await NI.importFiles([
      fakeFile('locked.docx', good),
      fakeFile('plain.docx', badZip),
      fakeFile('old.docx', plainCfb),
      fakeFile('note.txt', txt, 'text/plain')
    ], {
      folder: '',
      getPassword: async (file, retry) => { asked.push([file.name, retry]); return 'pw-1'; }
    });
    // пароль спрашивали только для настоящего шифрованного DOCX
    assert.deepEqual(asked, [['locked.docx', false]]);
    assert.deepEqual(res.notes.map((n) => n.title), ['Из Word', 'Простой текст']);
    assert.deepEqual(res.notes[1].body, 'строка два');
    assert.deepEqual(res.errors, [
      { name: 'plain.docx', code: 'bad-zip' },
      { name: 'old.docx', code: 'bad-zip' }
    ]);
  } finally {
    if (prevApp === undefined) delete globalThis.App; else globalThis.App = prevApp;
  }
});

test('noteimport: repeated wrong passwords stop after 10 retries with wrong-password', async () => {
  const enc = await NC.docxCrypt(docxZip('Закрыто', 'текст'), 'right', { spin: 17 });
  const created = [];
  const prevApp = globalThis.App;
  globalThis.App = { store: { createNote(o) { created.push(o); return o; } } };
  try {
    let calls = 0;
    const res = await NI.importFiles([fakeFile('x.docx', enc)], {
      getPassword: async () => { calls++; return 'wrong'; }
    });
    assert.equal(calls, 11); // первый ввод + 10 повторов
    assert.equal(res.notes.length, 0);
    assert.deepEqual(res.errors, [{ name: 'x.docx', code: 'wrong-password' }]);
    assert.equal(created.length, 0);
  } finally {
    if (prevApp === undefined) delete globalThis.App; else globalThis.App = prevApp;
  }
});
