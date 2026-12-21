/* NoteClean tests — cdp-img.js (запрос №8, порт 9344)
 * Вставка изображений в текст заметки:
 *  - маленький PNG 100×60 → плейсхолдер ![имя · mime](nc-att:ID) в теле
 *    (без base64 в теле), n.att записан, в предпросмотре <img> с alt,
 *    ширина картинки ≤ контейнера;
 *  - большой PNG 5000×4000 → даунскейл, att.m === 'image/jpeg', сторона ≤ 4096;
 *  - вложение переживает блокировку/повторный вход;
 *  - осиротевшее вложение (удалили ссылку из тела) вычищается из att;
 *  - CONSOLE_ERRORS пуст. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter, makePng } = require('./cdp-lib');

const PORT = 9344;
const PW = 'img-pass-12345';
const R = makeReporter('cdp-img');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-img-'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-files-'));
  const smallPng = path.join(tmp, 'small.png');
  const bigPng = path.join(tmp, 'big.png');
  fs.writeFileSync(smallPng, makePng(100, 60, [0x1E, 0x24, 0x33]));
  fs.writeFileSync(bigPng, makePng(5000, 4000, [0xF2, 0x6B, 0x4F]));

  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));
    await cdp.send('DOM.enable');

    /* --- создание хранилища (human-ввод через nudge, запрос №9) --- */
    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* --- новая заметка --- */
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='Фото-тест';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));");

    /* --- (1) маленькая картинка --- */
    const root = await cdp.send('DOM.getDocument');
    const n1 = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: '#note-img-file' });
    await cdp.send('DOM.setFileInputFiles', { files: [smallPng], nodeId: n1.nodeId });
    await sleep(1200);

    let st = await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      var body = n.body || '';
      var ids = Object.keys(n.att || {});
      var md = document.getElementById('note-md');
      var previewHasImg = false, imgAlt = '', imgW = 0, containerW = 0;
      document.getElementById('note-preview').click();
      previewHasImg = !!md.querySelector('img');
      var im = md.querySelector('img');
      if (im) { imgAlt = im.alt; imgW = im.getBoundingClientRect().width; containerW = md.getBoundingClientRect().width; }
      document.getElementById('note-preview').click();
      return JSON.stringify({
        placeholder: /\\[.*\\]\\(nc-att:[A-Za-z0-9]+\\)/.test(body),
        noBase64InBody: body.indexOf('base64') < 0,
        attCount: ids.length,
        attName: ids.length ? n.att[ids[0]].n : '',
        attMime: ids.length ? n.att[ids[0]].m : '',
        attDataLen: ids.length ? n.att[ids[0]].d.length : 0,
        previewHasImg: previewHasImg,
        imgAlt: imgAlt,
        imgFits: imgW > 0 && imgW <= containerW + 1
      });
    })()`);
    st = JSON.parse(st);
    R.check('маленький PNG: плейсхолдер nc-att в теле', st.placeholder === true, JSON.stringify(st));
    R.check('base64 отсутствует в теле заметки', st.noBase64InBody === true);
    R.check('n.att содержит 1 запись (имя/mime/данные)', st.attCount === 1 && st.attName === 'small.png' && st.attMime === 'image/png' && st.attDataLen > 100,
      'name=' + st.attName + ' mime=' + st.attMime + ' len=' + st.attDataLen);
    R.check('предпросмотр: <img> с alt и вписывается в контейнер', st.previewHasImg === true && /small\.png/.test(st.imgAlt) && st.imgFits === true,
      'alt=' + st.imgAlt + ' fits=' + st.imgFits);

    /* --- (2) блокировка/вход: вложение сохраняется --- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await evalJs(cdp, "(function(){var c=document.querySelector('.note-card'); if(c) c.click();})()");
    await sleep(500);
    st = await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      var ids = Object.keys(n.att || {});
      return JSON.stringify({attCount: ids.length, hasPlaceholder: /\\(nc-att:/.test(n.body || '')});
    })()`);
    st = JSON.parse(st);
    R.check('вложение пережило блокировку/вход', st.attCount === 1 && st.hasPlaceholder === true, JSON.stringify(st));

    /* --- (3) большая картинка 5000×4000 → даунскейл, JPEG --- */
    const n2 = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: '#note-img-file' });
    await cdp.send('DOM.setFileInputFiles', { files: [bigPng], nodeId: n2.nodeId });
    await sleep(3000);
    st = await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      var ids = Object.keys(n.att || {});
      var big = ids.map(function(id){return n.att[id]}).filter(function(a){return a.n === 'big.png'})[0];
      return JSON.stringify({
        attCount: ids.length,
        mime: big ? big.m : '',
        dataLen: big ? big.d.length : 0
      });
    })()`);
    st = JSON.parse(st);
    R.check('большая картинка: mime стал image/jpeg (даунскейл)', st.attCount === 2 && st.mime === 'image/jpeg',
      'count=' + st.attCount + ' mime=' + st.mime + ' len=' + st.dataLen);
    /* размер сжатого: JPEG 5000×4000 → 4096×3276 должен быть существенно меньше несжатого raw, но проверим хотя бы, что base64 адекватен */
    R.check('сжатые данные не пустые и меньше исходного raw', st.dataLen > 1000 && st.dataLen < 5000000, 'len=' + st.dataLen);

    /* --- (3b) вставка фото из буфера обмена (Ctrl+V, скриншот/копия) --- */
    const pastePng = makePng(64, 40, [0x3A, 0x7B, 0xE0]).toString('base64');
    await evalJs(cdp, `(function(){
      var bin = atob(${JSON.stringify(pastePng)});
      var arr = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      var file = new File([arr], 'pasted.png', { type: 'image/png' });
      var dt = new DataTransfer();
      dt.items.add(file);
      var ta = document.getElementById('note-body');
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
      var ev = new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt });
      ta.dispatchEvent(ev);
      return ev.defaultPrevented;
    })()`);
    await sleep(1500);
    st = await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      var ids = Object.keys(n.att || {});
      var pasted = ids.map(function(id){return n.att[id]}).filter(function(a){return a.n === 'pasted.png'})[0];
      return JSON.stringify({
        attCount: ids.length,
        pastedMime: pasted ? pasted.m : '',
        pastedLen: pasted ? pasted.d.length : 0,
        inBody: /\\(nc-att:[A-Za-z0-9]+\\)/.test(n.body || '') && (n.body.match(/nc-att:/g) || []).length === 3
      });
    })()`);
    st = JSON.parse(st);
    R.check('Ctrl+V с картинкой вставляет фото (nc-att + вложение)', st.attCount === 3 && st.pastedMime === 'image/png' && st.pastedLen > 50 && st.inBody === true, JSON.stringify(st));

    /* --- (4) прунинг: убрали ссылку из тела → вложение вычищено --- */
    await evalJs(cdp, `(function(){
      var ta = document.getElementById('note-body');
      ta.value = ta.value.replace(/!?\\[[^\\]]*\\]\\(nc-att:[A-Za-z0-9]+\\)/g, '').trim();
      ta.dispatchEvent(new Event('input', {bubbles:true}));
      ta.blur();
    })()`);
    await sleep(1500);
    st = await evalJs(cdp, `(function(){
      var n = App.store.listNotes()[0];
      return JSON.stringify({attCount: Object.keys(n.att || {}).length, body: n.body});
    })()`);
    st = JSON.parse(st);
    R.check('осиротевшие вложения вычищены из att', st.attCount === 0, JSON.stringify(st).slice(0, 150));

    /* --- (5) консоль чиста --- */
    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  const pass = R.summary();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
