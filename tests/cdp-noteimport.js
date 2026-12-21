/* NoteClean tests — cdp-noteimport.js (порт 9369, импорт заметок TXT/DOCX)
 *  - в списке заметок есть кнопка «Импорт» и скрытый input с accept .txt/.docx;
 *  - TXT (UTF-8) → заметка: первая строка заголовок, остальное текст;
 *  - TXT UTF-16LE с BOM декодируется;
 *  - DOCX (deflate) распаковывается: w:p → строки, w:t → текст (сущности XML),
 *    w:tab → \t, w:br → \n, w:pPr/w:tab не попадает в текст;
 *  - DOCX (stored, method 0) читается;
 *  - несколько файлов за раз → несколько заметок;
 *  - неподдерживаемый формат / битый DOCX → понятная ошибка, счётчик заметок не растёт;
 *  - чистый JS inflate (fallback) совпадает с zlib.deflateRawSync;
 *  - в EN-режиме элементы импорта переведены, а содержимое заметок — нет. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const zlib = require('zlib');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9369;
const PW = 'noteimport-pass-1';
const R = makeReporter('cdp-noteimport');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------- ZIP-писатель (stored / deflate) для фикстур DOCX ---------- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const ent of entries) {
    const name = Buffer.from(ent.name, 'utf8');
    const raw = Buffer.isBuffer(ent.data) ? ent.data : Buffer.from(ent.data, 'utf8');
    const method = ent.deflate ? 8 : 0;
    const comp = ent.deflate ? zlib.deflateRawSync(raw) : raw;
    const crc = crc32(raw);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt16LE(0, 10); lh.writeUInt16LE(0x21, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(raw.length, 22);
    lh.writeUInt16LE(name.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, name, comp);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt16LE(0, 12); ch.writeUInt16LE(0x21, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(raw.length, 24);
    ch.writeUInt16LE(name.length, 28);
    ch.writeUInt16LE(0, 30); ch.writeUInt16LE(0, 32);
    ch.writeUInt16LE(0, 34); ch.writeUInt16LE(0, 36);
    ch.writeUInt32LE(0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, name);
    offset += lh.length + name.length + comp.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}
function docxXml(body) {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    body + '</w:body></w:document>';
}
function makeDocx(body, deflate) {
  return makeZip([
    { name: '[Content_Types].xml', data: '<?xml version="1.0"?><Types/>', deflate: false },
    { name: 'word/document.xml', data: docxXml(body), deflate: !!deflate }
  ]);
}

async function setFiles(cdp, selector, files) {
  const root = await cdp.send('DOM.getDocument', { depth: -1 });
  const n = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector });
  await cdp.send('DOM.setFileInputFiles', { files, nodeId: n.nodeId });
  await sleep(700);
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-noteimport-'));
  const fixDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-noteimport-fix-'));
  const fTxt = path.join(fixDir, 'Заметка из TXT.txt');
  fs.writeFileSync(fTxt, '\uFEFFЗаметка из TXT\nПервая строка тела\nВторая строка\n', 'utf8');
  const fUtf16 = path.join(fixDir, 'utf16.txt');
  fs.writeFileSync(fUtf16, Buffer.from('\uFEFFЗаголовок UTF-16\r\nтело в юникоде\r\n', 'utf16le'));
  const docxBody =
    '<w:p><w:r><w:t>Отчёт &amp; разбор</w:t></w:r></w:p>' +
    '<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>' +
    '<w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Строка с табом:</w:t><w:tab/><w:t>значение</w:t><w:br/><w:t>после переноса</w:t></w:r></w:p>' +
    '<w:p/>' +
    '<w:p><w:r><w:t>Последний абзац &lt;tag&gt;</w:t></w:r></w:p>';
  const fDocx = path.join(fixDir, 'Отчёт.docx');
  fs.writeFileSync(fDocx, makeDocx(docxBody, true));
  const fDocxStored = path.join(fixDir, 'stored.docx');
  fs.writeFileSync(fDocxStored, makeDocx('<w:p><w:r><w:t>Только строка</w:t></w:r></w:p>', false));
  const fBad = path.join(fixDir, 'bad.docx');
  fs.writeFileSync(fBad, Buffer.from('это точно не zip-архив, а просто текст'));
  const fPdf = path.join(fixDir, 'doc.pdf');
  fs.writeFileSync(fPdf, '%PDF-1.4\n');
  const fMulti1 = path.join(fixDir, 'multi1.txt');
  fs.writeFileSync(fMulti1, 'Первая заметка\nтело один', 'utf8');
  const fMulti2 = path.join(fixDir, 'multi2.txt');
  fs.writeFileSync(fMulti2, 'Вторая заметка\nтело два', 'utf8');
  const fEn = path.join(fixDir, 'en-note.txt');
  fs.writeFileSync(fEn, 'Секретная заметка\nТело заметки не переводится', 'utf8');

  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value=" + JSON.stringify(PW) + ";" +
                      "document.getElementById('cr-pw2').value=" + JSON.stringify(PW));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(400);

    /* ---------- (1) элементы импорта в списке заметок ---------- */
    const ui = JSON.parse(await evalJs(cdp, `(function(){
      var b = document.getElementById('btn-import-notes');
      var i = document.getElementById('note-import-file');
      return JSON.stringify({
        btn: !!b, text: b ? b.textContent.trim() : '', title: b ? b.getAttribute('title') : '',
        visible: !!(b && b.getBoundingClientRect().width > 0),
        input: !!i, multiple: !!(i && i.multiple), accept: i ? i.getAttribute('accept') : '',
        hidden: !!(i && getComputedStyle(i).opacity === '0')
      });
    })()`));
    R.check('кнопка «Импорт» и скрытый input (multiple, accept .txt/.md/.docx)',
      ui.btn && ui.visible && ui.text === 'Импорт' && /TXT/.test(ui.title) && /DOCX/.test(ui.title) &&
      ui.input && ui.multiple && ui.hidden && /\.txt/.test(ui.accept) && /\.docx/.test(ui.accept) && /\.md/.test(ui.accept),
      JSON.stringify(ui));

    /* ---------- (2) TXT UTF-8 ---------- */
    await setFiles(cdp, '#note-import-file', [fTxt]);
    await waitFor(cdp, "App.store.listNotes().length === 1", 8000);
    const note1 = JSON.parse(await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      return JSON.stringify({ title: n.title, body: n.body, open: document.getElementById('note-title').value,
        card: document.querySelector('#note-cards .note-card') ? document.querySelector('#note-cards .note-card').innerText : '',
        toast: document.getElementById('toasts').innerText, log: App.store.get('actionLog', []) });
    })()`));
    R.check('TXT UTF-8 → заголовок из первой строки, тело из остальных, заметка открыта',
      note1.title === 'Заметка из TXT' && note1.body === 'Первая строка тела\nВторая строка' &&
      note1.open === 'Заметка из TXT' && /Заметка из TXT/.test(note1.card) && /Импортирована заметка/.test(note1.toast),
      JSON.stringify(note1));
    R.check('журнал: «Импорт заметок: 1»', note1.log.some((l) => /Импорт заметок: 1/.test(l.text || '')), JSON.stringify(note1.log));

    /* ---------- (3) DOCX deflate ---------- */
    await setFiles(cdp, '#note-import-file', [fDocx]);
    await waitFor(cdp, "App.store.listNotes().length === 2", 8000);
    const note2 = JSON.parse(await evalJs(cdp, `(function(){
      var n = App.store.listNotes().filter(function(x){return /Отчёт/.test(x.title);})[0] || {};
      return JSON.stringify({ title: n.title, body: n.body });
    })()`));
    R.check('DOCX (deflate): w:p → строки, w:t с сущностями XML, w:tab → \\t, w:br → \\n, w:pPr выкинут',
      note2.title === 'Отчёт & разбор' &&
      note2.body === 'Строка с табом:\tзначение\nпосле переноса\nПоследний абзац <tag>',
      JSON.stringify(note2));

    /* ---------- (4) DOCX stored ---------- */
    await setFiles(cdp, '#note-import-file', [fDocxStored]);
    await waitFor(cdp, "App.store.listNotes().length === 3", 8000);
    const note3 = JSON.parse(await evalJs(cdp, `(function(){
      var n = App.store.listNotes().filter(function(x){return /Только строка/.test(x.title);})[0] || {};
      return JSON.stringify({ title: n.title, body: n.body });
    })()`));
    R.check('DOCX (stored, method 0): одна строка → заголовок, тело пустое',
      note3.title === 'Только строка' && note3.body === '', JSON.stringify(note3));

    /* ---------- (5) TXT UTF-16LE с BOM ---------- */
    await setFiles(cdp, '#note-import-file', [fUtf16]);
    await waitFor(cdp, "App.store.listNotes().length === 4", 8000);
    const note4 = JSON.parse(await evalJs(cdp, `(function(){
      var n = App.store.listNotes().filter(function(x){return /UTF-16/.test(x.title);})[0] || {};
      return JSON.stringify({ title: n.title, body: n.body });
    })()`));
    R.check('TXT UTF-16LE с BOM: заголовок и тело декодированы, BOM снят',
      note4.title === 'Заголовок UTF-16' && note4.body === 'тело в юникоде', JSON.stringify(note4));

    /* ---------- (6) ошибки: PDF и битый DOCX ---------- */
    await setFiles(cdp, '#note-import-file', [fPdf]);
    await sleep(300);
    const errPdf = JSON.parse(await evalJs(cdp, "JSON.stringify({n: App.store.listNotes().length, t: document.getElementById('toasts').innerText})"));
    R.check('PDF отклоняется: «Неподдерживаемый формат файла», заметок не прибавилось',
      errPdf.n === 4 && /Неподдерживаемый формат файла/.test(errPdf.t), JSON.stringify(errPdf));
    await setFiles(cdp, '#note-import-file', [fBad]);
    await sleep(300);
    const errBad = JSON.parse(await evalJs(cdp, "JSON.stringify({n: App.store.listNotes().length, t: document.getElementById('toasts').innerText})"));
    R.check('битый DOCX: «Не удалось разобрать DOCX», заметок не прибавилось',
      errBad.n === 4 && /Не удалось разобрать DOCX/.test(errBad.t), JSON.stringify(errBad));

    /* ---------- (7) несколько файлов за раз ---------- */
    await setFiles(cdp, '#note-import-file', [fMulti1, fMulti2]);
    await waitFor(cdp, "App.store.listNotes().length === 6", 8000);
    const multi = JSON.parse(await evalJs(cdp, `(function(){
      var ts = App.store.listNotes().map(function(n){return n.title;});
      return JSON.stringify({ ts: ts, toast: document.getElementById('toasts').innerText,
        log: App.store.get('actionLog', []).filter(function(l){return /Импорт заметок: 2/.test(l.text || '');}).length });
    })()`));
    R.check('два файла за раз → две заметки, тост «Импортировано заметок: 2», журнал',
      /Первая заметка/.test(multi.ts.join('|')) && /Вторая заметка/.test(multi.ts.join('|')) &&
      /Импортировано заметок: 2/.test(multi.toast) && multi.log >= 1, JSON.stringify(multi));

    /* ---------- (8) чистый JS inflate ---------- */
    const raw = Buffer.from('NoteClean: проверка встроенного inflate — повтор, повтор, повтор! '.repeat(20), 'utf8');
    const comp = zlib.deflateRawSync(raw);
    const infOk = await evalJs(cdp, `(function(){
      try {
        var b = atob(${JSON.stringify(comp.toString('base64'))});
        var u = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
        var out = NC.noteImport.jsInflateRaw(u);
        var txt = new TextDecoder('utf-8').decode(out);
        return txt === ${JSON.stringify(raw.toString('utf8'))};
      } catch (e) { return 'ERR ' + e.message; }
    })()`);
    R.check('встроенный JS inflate (fallback) распаковывает deflate-поток', infOk === true, String(infOk));

    /* ---------- (9) EN-режим: подписи переведены, содержимое — нет ---------- */
    await evalJs(cdp, "NC.i18n.apply('en')");
    await sleep(200);
    const enUi = JSON.parse(await evalJs(cdp, `JSON.stringify({
      btn: document.getElementById('btn-import-notes').textContent.trim(),
      title: document.getElementById('btn-import-notes').getAttribute('title')
    })`));
    R.check('EN: кнопка «Import», подсказка «Import notes from TXT or DOCX»',
      enUi.btn === 'Import' && enUi.title === 'Import notes from TXT or DOCX', JSON.stringify(enUi));
    await setFiles(cdp, '#note-import-file', [fEn]);
    await waitFor(cdp, "App.store.listNotes().length === 7", 8000);
    const enNote = JSON.parse(await evalJs(cdp, `(function(){
      var n = App.store.listNotes().filter(function(x){return /Секретная заметка/.test(x.title);})[0] || {};
      return JSON.stringify({ title: n.title, body: n.body, toast: document.getElementById('toasts').innerText });
    })()`));
    R.check('EN: импорт заметки переведён в тосте, но заголовок и текст заметки — русские без изменений',
      enNote.title === 'Секретная заметка' && enNote.body === 'Тело заметки не переводится' &&
      /Note imported/.test(enNote.toast), JSON.stringify(enNote));
    await evalJs(cdp, "NC.i18n.apply('ru')");
    await sleep(200);
    const ruBack = await evalJs(cdp, "document.getElementById('btn-import-notes').textContent.trim()");
    R.check('RU обратно: кнопка снова «Импорт»', ruBack === 'Импорт', ruBack);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(fixDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
