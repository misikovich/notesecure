/* NoteClean tests — cdp-features.js (порт 9363, запросы №17, №21, №23–№27)
 *  №17 архив: кнопка в редакторе, папка «Архив», возврат, поиск, свайп сверху.
 *  №21 переключатель RU/ENG на статических подписях.
 *  №23 App.handleBack(): модалка → редактор → раздел → false.
 *  №24 автоблокировка: одно значение для бездействия/фона (проверяем JS-часть).
 *  №25 размер карточек (CSS-переменная, запоминается в настройках).
 *  №26 заметка без заголовка — в карточке первая строка текста.
 *  №27 DOCX: пароль профиля, настоящий CFB/AES-контейнер, неверный пароль. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9363;
const PW = 'features-pass-123';
const R = makeReporter('cdp-features');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-features-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- заметки: обычная и без заголовка (№26) ---------- */
    async function newNote(title, body) {
      await nudge(cdp);
      await evalJs(cdp, "document.getElementById('btn-new-note').click()");
      await evalJs(cdp, "document.getElementById('note-title').value=" + JSON.stringify(title) + ";" +
        "document.getElementById('note-body').value=" + JSON.stringify(body) + ";" +
        "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));" +
        "document.getElementById('note-body').dispatchEvent(new Event('input',{bubbles:true}))");
      await sleep(1000);
      return await evalJs(cdp, "App.store.listNotes().length");
    }

    await newNote('Архивная заметка', 'секретный текст для архива');
    await evalJs(cdp, "document.getElementById('ed-back').click()");
    await newNote('', 'Первая строка без заголовка\nвторая строка');
    await evalJs(cdp, "document.getElementById('ed-back').click()");
    await sleep(300);

    const cardCheck = await evalJs(cdp, `(function(){
      function pick(c){
        var t = c.querySelector('.t');
        return { t: t.textContent, x: c.querySelector('.x').textContent,
                 cls: t.className, fw: getComputedStyle(t).fontWeight };
      }
      var cards = document.querySelectorAll('#note-cards .note-card');
      var titled = null;
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].querySelector('.t').textContent === 'Архивная заметка') titled = pick(cards[i]);
      }
      return { first: pick(cards[0]), titled: titled };
    })()`);
    R.check('№26: без заголовка заголовком стала первая строка текста',
      cardCheck.first.t === 'Первая строка без заголовка' && cardCheck.first.x === 'вторая строка',
      JSON.stringify(cardCheck.first));
    R.check('№31: в карточке есть и заголовок, и следующая строка текста',
      cardCheck.first.fw === '600' && !/fallback/.test(cardCheck.first.cls) &&
      cardCheck.first.x === 'вторая строка' &&
      cardCheck.titled && cardCheck.titled.t === 'Архивная заметка' &&
      cardCheck.titled.x === 'секретный текст для архива',
      JSON.stringify(cardCheck));

    /* ---------- архив (№17) ---------- */
    await evalJs(cdp, `(function(){
      var cards = document.querySelectorAll('#note-cards .note-card');
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].querySelector('.t').textContent === 'Архивная заметка') { cards[i].click(); return true; }
      }
      return false;
    })()`);
    await waitFor(cdp, "document.body.classList.contains('editing')");
    await evalJs(cdp, "document.getElementById('note-arch').click()");
    await waitFor(cdp, "!document.body.classList.contains('editing')");
    const archived = await evalJs(cdp, `JSON.stringify((function(){
      return {
        inList: Array.prototype.some.call(document.querySelectorAll('#note-cards .note-card'), function(c){
          return /Архивная заметка/.test(c.textContent);
        }),
        count: document.getElementById('archive-count').textContent,
        stored: App.store.listArchive().length
      };
    })())`);
    const ar = JSON.parse(archived);
    R.check('№17: «В архив» убирает заметку из списка и кладёт в архив',
      ar.inList === false && ar.count === '(1)' && ar.stored === 1, archived);

    /* свайп сверху вниз открывает архив */
    await evalJs(cdp, `(function(){
      document.dispatchEvent(new PointerEvent('pointerdown', { bubbles:true, clientX:200, clientY:10, pointerId:7, button:0, pointerType:'mouse' }));
      document.dispatchEvent(new PointerEvent('pointerup',   { bubbles:true, clientX:200, clientY:220, pointerId:7, button:0, pointerType:'mouse' }));
      return true;
    })()`);
    await sleep(400);
    const opened = await evalJs(cdp, `JSON.stringify({
      active: document.getElementById('folder-archive').classList.contains('primary'),
      cards: document.querySelectorAll('#note-cards .note-card').length
    })`);
    R.check('№17: длинный свайп сверху вниз открывает архив',
      JSON.parse(opened).active === true && JSON.parse(opened).cards === 1, opened);

    /* архивная заметка не находится поиском в общем списке */
    await evalJs(cdp, "document.getElementById('folder-list').querySelector('.folder-item').click()");
    await sleep(300);
    await evalJs(cdp, "document.getElementById('notes-search').value='секретный';" +
      "document.getElementById('notes-search').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(300);
    R.check('№17: архивная заметка не участвует в поиске',
      await evalJs(cdp, "document.querySelectorAll('#note-cards .note-card').length === 0"));
    await evalJs(cdp, "document.getElementById('notes-search').value='';" +
      "document.getElementById('notes-search').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(200);
    await evalJs(cdp, "document.getElementById('folder-archive').click()");
    await sleep(300);

    /* возврат из архива */
    await evalJs(cdp, "document.querySelector('#note-cards .note-card').click()");
    await waitFor(cdp, "!!document.querySelector('#modals .modal')");
    await evalJs(cdp, `(function(){
      var b = Array.prototype.slice.call(document.querySelectorAll('#modals .modal .actions button'));
      var x = b.filter(function(v){ return /Вернуть из архива/.test(v.textContent); })[0];
      if (x) x.click(); return !!x;
    })()`);
    await sleep(400);
    const restored = await evalJs(cdp, `JSON.stringify({
      archive: App.store.listArchive().length,
      all: App.store.listNotes().length
    })`);
    R.check('№17: заметка возвращается из архива',
      JSON.parse(restored).archive === 0 && JSON.parse(restored).all === 2, restored);

    /* ---------- №23 системная кнопка «Назад» ---------- */
    await evalJs(cdp, "document.getElementById('folder-list').querySelector('.folder-item').click()");
    await sleep(300);
    const backCheck = await evalJs(cdp, `(function(){
      var cards = document.querySelectorAll('#note-cards .note-card');
      var out = {};
      /* модалка: бэк закрывает её */
      var m = App.modal({ title: 'test', body: '<p>x</p>' });
      out.modal = App.handleBack() === true;
      out.modalClosed = !document.querySelector('#modals .modal');
      /* другой раздел: бэк возвращает в заметки */
      App.navigate('graph');
      out.section = App.handleBack() === true && App.view === 'notes';
      /* редактор: бэк выходит в список */
      cards = document.querySelectorAll('#note-cards .note-card');
      cards[0].click();
      out.editing = document.body.classList.contains('editing');
      out.editor = App.handleBack() === true && !document.body.classList.contains('editing');
      /* обычный список: false — Java выходит из приложения */
      out.list = App.handleBack() === false;
      return JSON.stringify(out);
    })()`);
    const bc = JSON.parse(backCheck);
    R.check('№23: «Назад» закрывает модалку, редактор и раздел, но не список',
      bc.modal && bc.modalClosed && bc.section && bc.editing && bc.editor && bc.list, backCheck);

    /* ---------- №24 автоблокировка ---------- */
    const lock = await evalJs(cdp, `(function(){
      App.store.set('autoLock', 60); App.armLock();
      var on = { sec: App.autoLockSec, timer: !!App._lockTimer };
      App.store.set('autoLock', 0); App.armLock();
      var off = { sec: App.autoLockSec, timer: !!App._lockTimer };
      App.store.set('autoLock', 3600); App.armLock();
      return JSON.stringify({ on: on, off: off });
    })()`);
    const lk = JSON.parse(lock);
    R.check('№24: autoLock=60 ставит таймер, autoLock=0 — не блокирует',
      lk.on.sec === 60 && lk.on.timer === true && lk.off.sec === 0 && lk.off.timer === false, lock);

    /* ---------- №25 размер карточек ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await sleep(300);
    const sizes = await evalJs(cdp, `(function(){
      var el = document.getElementById('st-card-size');
      el.value = 'large'; el.dispatchEvent(new Event('change',{bubbles:true}));
      var out = { css: getComputedStyle(document.body).getPropertyValue('--card-min').trim(),
                  saved: App.store.get('cardSize'), attr: document.body.getAttribute('data-card-size') };
      el.value = 'medium'; el.dispatchEvent(new Event('change',{bubbles:true}));
      return JSON.stringify(out);
    })()`);
    const sz = JSON.parse(sizes);
    R.check('№25: размер карточек large сохраняется в настройках',
      sz.css === '240px' && sz.saved === 'large' && sz.attr === 'large', sizes);

    /* ---------- №21 RU/ENG ---------- */
    const i18n = await evalJs(cdp, `(function(){
      var el = document.getElementById('st-lang');
      el.value = 'en'; el.dispatchEvent(new Event('change',{bubbles:true}));
      var out = { lang: NC.i18n.lang, htmlLang: document.documentElement.lang,
                  notes: document.querySelector('#sidebar nav button[data-view="notes"] .nav-label').textContent,
                  settings: document.querySelector('#sidebar nav button[data-view="settings"] .nav-label').textContent };
      el.value = 'ru'; el.dispatchEvent(new Event('change',{bubbles:true}));
      out.back = document.querySelector('#sidebar nav button[data-view="notes"] .nav-label').textContent;
      return JSON.stringify(out);
    })()`);
    const i18 = JSON.parse(i18n);
    R.check('№21: RU/ENG переключает подписи и возвращается обратно',
      i18.lang === 'en' && i18.htmlLang === 'en' && i18.notes === 'Notes' &&
      i18.settings === 'Settings' && i18.back === 'Заметки', i18n);

    /* ---------- №27 DOCX с паролем профиля ---------- */
    /* ---------- №33: несколько паутин (независимые графы) ---------- */
    await evalJs(cdp, "App.navigate('graph')");
    await waitFor(cdp, "!document.getElementById('view-graph').classList.contains('hidden')");
    const web0 = await evalJs(cdp, "JSON.stringify({ws: NC.graph.webs().length, act: NC.graph.activeWeb(), opt: document.getElementById('g-web').options.length})");
    const w0 = JSON.parse(web0);
    R.check('№33: в паутине есть выбор графа и основная паутина', w0.ws >= 1 && w0.opt === w0.ws, web0);
    await evalJs(cdp, "document.getElementById('g-web-new').click()");
    await waitFor(cdp, "!!document.getElementById('gw-name')");
    await evalJs(cdp, "document.getElementById('gw-name').value='Вторая паутина';" +
      "document.querySelector('#modals .modal .actions button.primary').click()");
    await waitFor(cdp, "NC.graph.webs().length===2 && NC.graph.activeWeb()!=='main'", 8000);
    await evalJs(cdp, "App.store.addNode({label:'Узел второй', web: NC.graph.activeWeb()}); App.save(true); NC.ui.render('graph', true);");
    await waitFor(cdp, "NC.graph.nodes().length===1");
    await evalJs(cdp, "var s=document.getElementById('g-web'); s.value='main'; s.dispatchEvent(new Event('change'))");
    await waitFor(cdp, "NC.graph.activeWeb()==='main' && NC.graph.nodes().length===0");
    await evalJs(cdp, "var s=document.getElementById('g-web');" +
      "s.value=NC.graph.webs().filter(function(w){return w.name==='Вторая паутина'})[0].id;" +
      "s.dispatchEvent(new Event('change'))");
    await waitFor(cdp, "NC.graph.nodes().length===1");
    R.check('№33: узлы одной паутины не видны в другой', true);
    await evalJs(cdp, "document.getElementById('g-web-rename').click()");
    await waitFor(cdp, "!!document.getElementById('gw-rename')");
    await evalJs(cdp, "document.getElementById('gw-rename').value='Проект';" +
      "document.querySelector('#modals .modal .actions button.primary').click()");
    await waitFor(cdp, "NC.graph.webs().some(function(w){return w.name==='Проект'})", 5000);
    R.check('№33: паутину можно переименовать',
      await evalJs(cdp, "document.getElementById('g-web').options[document.getElementById('g-web').selectedIndex].textContent === 'Проект'"));
    await evalJs(cdp, "document.getElementById('g-web-del').click()");
    await waitFor(cdp, "!!document.querySelector('#modals .modal')");
    await nudge(cdp);
    await evalJs(cdp, `(function(){ var b=document.querySelectorAll('#modals .modal .actions button'); b[b.length-1].click(); })()`);
    await waitFor(cdp, "NC.graph.webs().length===1 && NC.graph.activeWeb()==='main' && NC.graph.nodes().length===0", 8000);
    R.check('№33: паутина удаляется вместе со своими узлами', true);

    await evalJs(cdp, "document.getElementById('ex-docx').click()");
    await waitFor(cdp, "!!document.querySelector('#ex-docx-pw')");
    R.check('№27: поле пароля DOCX маскируется (type=password, без кнопок показа)',
      await evalJs(cdp, "document.getElementById('ex-docx-pw').type === 'password' && " +
        "document.querySelectorAll('button.pw-toggle,[data-pw-toggle],.pw-reveal,.toggle-password').length === 0 && " +
        "Array.prototype.some.call(document.styleSheets, function (s) { try { return Array.prototype.some.call(s.cssRules, function (r) { return /::-ms-reveal/.test(r.selectorText || '') && r.style && r.style.display === 'none'; }); } catch (e) { return false; } })"));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('ex-docx-pw').value='wrong-password';" +
      "document.querySelector('#modals .modal .actions button.primary').click()");
    await waitFor(cdp, "!document.getElementById('ex-docx-err').classList.contains('hidden')", 20000);
    R.check('№27: чужой пароль отклоняется',
      /не совпадает/.test(await evalJs(cdp, "document.getElementById('ex-docx-err').textContent")));
    await evalJs(cdp, "document.getElementById('ex-docx-pw').value='" + PW + "';" +
      "document.querySelector('#modals .modal .actions button.primary').click()");
    await waitFor(cdp, "!document.querySelector('#ex-docx-pw')", 30000);
    await waitFor(cdp, "/Экспортировано \\(DOCX/.test(document.getElementById('ex-msg').textContent)", 60000);

    const expDir = path.join(dataDir, 'data', 'exports');
    let file = null, bytes = null;
    for (let i = 0; i < 40 && !file; i++) {
      if (fs.existsSync(expDir)) {
        const list = fs.readdirSync(expDir).filter((n) => /\.docx$/i.test(n));
        if (list.length) { file = path.join(expDir, list[0]); bytes = fs.readFileSync(file); }
      }
      if (!file) await sleep(250);
    }
    const magic = bytes ? bytes.subarray(0, 8).toString('hex') : '';
    if (bytes && process.env.NC_KEEP_EXPORT) {
      try { fs.writeFileSync(process.env.NC_KEEP_EXPORT, bytes); } catch (e) { /* ignore */ }
    }
    const text = bytes ? bytes.toString('latin1') : '';
    const hex = bytes ? bytes.toString('hex') : '';
    const encPkgName = Buffer.from('EncryptedPackage', 'utf16le').toString('hex');
    R.check('№27: DOCX — OLE/CFB-контейнер с Agile-шифрованием',
      !!bytes && magic === 'd0cf11e0a1b11ae1' &&
      /<encryption /.test(text) && /ChainingModeCBC/.test(text) &&
      hex.indexOf(encPkgName) >= 0, 'file=' + (file && path.basename(file)) + ' magic=' + magic + ' size=' + (bytes && bytes.length));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join(' | '));
  } catch (e) {
    console.error('FATAL', e && e.stack || e);
    errs.push('FATAL ' + (e && e.message));
  } finally {
    const ok = R.summary();
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(500);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    process.exit(ok ? 0 : 1);
  }
})();
