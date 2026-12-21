/* NoteClean tests — cdp-i18n.js (порт 9370, полная локализация RU/ENG)
 *  - экран создания в EN: все подписи/подсказки переведены, кириллицы нет;
 *  - RU → EN → RU возвращает точный русский текст (снимки innerText разделов);
 *  - все разделы (заметки, паутина, цепочки, синхронизация, настройки) в EN
 *    не содержат непереведённых русских строк (кроме имён авторов/ИИ-credit
 *    и пользовательского контента);
 *  - пользовательский контент (заметки, папки, цепочки, узлы) не переводится;
 *  - динамическая модалка в EN переведена;
 *  - экран блокировки в EN: ошибка «Wrong password or key file. Attempts left: N»;
 *    после 3-й ошибки тайм-аут и фоновая перерисовка сохраняют английский
 *    префикс (hadBad ловит и русский, и английский текст). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9370;
const PW = 'i18n-audit-pass-1';
const WRONG = 'wrong-pass-999';
const R = makeReporter('cdp-i18n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const COLLECT = `(function(){
  var out = [];
  var CYR = /[А-Яа-яЁё]/;
  var skipSel = '#note-title, #note-body, #note-md, #note-cards, #note-fields, textarea, input, #tag-list, #dl-folders, [data-nc-notr], #g-results, #chain-cards .t, #log-box, #toasts, #sb-status, #g-inspector input, #g-inspector textarea, #chain-title, #chain-desc';
  function vis(el){ if(!el) return false; var r = el.getBoundingClientRect(); if (r.width<=0||r.height<=0) return false; var cs=getComputedStyle(el); return cs.visibility!=='hidden' && cs.display!=='none' && !el.closest('.hidden'); }
  var w = document.createTreeWalker(document.body, 4, null), n;
  while ((n = w.nextNode())) {
    var v = (n.nodeValue||'').trim(); if (!v || !CYR.test(v)) continue;
    var p = n.parentElement; if (!p || p.closest(skipSel) || !vis(p)) continue;
    out.push(v);
  }
  document.querySelectorAll('[placeholder],[title],[aria-label],[data-short]').forEach(function(el){
    if (!vis(el) || el.closest(skipSel)) return;
    ['placeholder','title','aria-label','data-short'].forEach(function(a){
      var v = el.getAttribute(a); if (v && CYR.test(v)) out.push(v);
    });
  });
  return JSON.stringify(Array.from(new Set(out)));
})()`;

/* допустимая кириллица в EN: подписи авторов/ИИ и пользовательский контент */
function allowed(s) {
  return s.indexOf('Zентриzт') >= 0 || s.indexOf('СЕРКЕТНЫЙ ДИПСИК API') >= 0 ||
    s.indexOf('Описание цепочки') >= 0 || s.indexOf('Цепочка про Паутину') >= 0 ||
    s.indexOf('Секретная заметка') >= 0 || s.indexOf('Работа') >= 0;
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-i18n-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));
    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");

    /* ---------- (1) экран создания: EN ---------- */
    await evalJs(cdp, "NC.i18n.apply('en')");
    await sleep(200);
    const crEn = JSON.parse(await evalJs(cdp, `JSON.stringify({
      go: document.getElementById('cr-go').textContent.trim(),
      pwLabel: document.getElementById('cr-pw1-row').innerText,
      imp: document.getElementById('cr-import').textContent.trim(),
      lang: NC.i18n.lang, htmlLang: document.documentElement.lang,
      left: JSON.parse(${COLLECT})
    })`));
    R.check('экран создания EN: «Create vault», «Password», «Sign in by import», кириллицы нет',
      crEn.go === 'Create vault' && /Password/.test(crEn.pwLabel || '') && /at least 8 characters/.test(crEn.pwLabel || '') &&
      /Sign in by import/.test(crEn.imp) &&
      crEn.lang === 'en' && crEn.htmlLang === 'en' && crEn.left.filter((s) => !allowed(s)).length === 0,
      JSON.stringify({ go: crEn.go, pwLabel: crEn.pwLabel, imp: crEn.imp, left: crEn.left }));

    /* ---------- (2) RU обратно: точное восстановление ---------- */
    await evalJs(cdp, "NC.i18n.apply('ru')");
    await sleep(200);
    const crRu = await evalJs(cdp, "document.getElementById('cr-go').textContent.trim()");
    const crLeft = JSON.parse(await evalJs(cdp, `JSON.stringify({ imp: document.getElementById('cr-import').textContent.trim() })`));
    R.check('экран создания RU обратно: «Создать хранилище», «Войти по импорту»',
      crRu === 'Создать хранилище' && crRu === 'Создать хранилище' && crLeft.imp === 'Войти по импорту', crRu + ' | ' + crLeft.imp);

    /* ---------- создаём профиль и русский пользовательский контент ---------- */
    await evalJs(cdp, "document.getElementById('cr-pw1').value=" + JSON.stringify(PW) + ";" +
                      "document.getElementById('cr-pw2').value=" + JSON.stringify(PW));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(400);
    await evalJs(cdp, `(function(){
      App.store.createNote({title:'Секретная заметка', body:'Текст заметки про Заметки и Настройки', folder:'Работа', tags:['тег']});
      App.store.createNote({title:'Вторая', body:'тело'});
      var c = App.store.createChain({title:'Цепочка про Паутину', desc:'Описание цепочки'});
      App.store.chainAddItem(c.id, {comment:'коммент'});
      App.store.addNode({label:'Узел Иванов', kind:'person', desc:'Описание узла'});
      App.save(true);
    })()`);
    await sleep(300);

    const snapRu = {};
    for (const v of ['notes', 'graph', 'chains', 'sync', 'settings']) {
      await evalJs(cdp, "App.navigate('" + v + "')");
      await sleep(250);
      snapRu[v] = await evalJs(cdp, "(function(){var e=document.getElementById('view-" + v + "');return e?e.innerText:'';})()");
    }

    /* ---------- (3) все разделы в EN ---------- */
    await evalJs(cdp, "App.navigate('notes')");
    await evalJs(cdp, "NC.i18n.apply('en')");
    await sleep(200);
    const leftovers = [];
    for (const v of ['notes', 'graph', 'chains', 'sync', 'settings']) {
      await evalJs(cdp, "App.navigate('" + v + "')");
      await sleep(350);
      const arr = JSON.parse(await evalJs(cdp, COLLECT));
      arr.filter((s) => !allowed(s)).forEach((s) => leftovers.push(v + ': ' + s));
    }
    R.check('EN: в разделах нет непереведённых русских строк (кроме авторов и контента пользователя)',
      leftovers.length === 0, leftovers.slice(0, 8).join(' | '));
    const navEn = await evalJs(cdp, `JSON.stringify({
      notes: document.querySelector('#sidebar nav button[data-view="notes"] .nav-label').textContent,
      web: document.querySelector('#sidebar nav button[data-view="graph"] .nav-label').textContent,
      chains: document.querySelector('#sidebar nav button[data-view="chains"] .nav-label').textContent,
      sync: document.querySelector('#sidebar nav button[data-view="sync"] .nav-label').textContent,
      settings: document.querySelector('#sidebar nav button[data-view="settings"] .nav-label').textContent,
      lock: document.getElementById('btn-lock').innerText.trim(),
      fit: document.getElementById('g-fit') ? document.getElementById('g-fit').textContent.trim() : ''
    })`);
    const nav = JSON.parse(navEn);
    R.check('EN: навигация Notes / Web / Chains / Sync / Settings / Lock',
      nav.notes === 'Notes' && nav.web === 'Web' && nav.chains === 'Chains' && nav.sync === 'Sync' &&
      nav.settings === 'Settings' && nav.lock === 'Lock', navEn);

    /* ---------- (4) пользовательский контент не переведён ---------- */
    const user = JSON.parse(await evalJs(cdp, `(function(){
      App.navigate('notes'); NC.ui.render('notes', true);
      var cards = Array.from(document.querySelectorAll('#note-cards .note-card')).map(function(c){return c.innerText;});
      var folders = document.getElementById('folder-list').innerText;
      App.navigate('chains'); NC.ui.render('chains', true);
      var chain = document.getElementById('chain-cards').innerText;
      App.navigate('graph'); NC.ui.render('graph', true);
      var w = NC.graph.webs()[0];
      return JSON.stringify({ cards: cards, folders: folders, chain: chain, nodeLabel: (NC.graph.nodes()[0]||{}).label, chainTitle: (App.store.listChains()[0]||{}).title });
    })()`));
    R.check('EN: заметки, папка «Работа», цепочка и узел остались на русском',
      /Секретная заметка/.test(user.cards.join('|')) && /Текст заметки про Заметки и Настройки/.test(user.cards.join('|')) &&
      /Работа/.test(user.folders) && /Цепочка про Паутину/.test(user.chain) && /Описание цепочки/.test(user.chain) &&
      user.nodeLabel === 'Узел Иванов' && user.chainTitle === 'Цепочка про Паутину', JSON.stringify(user));

    /* ---------- (5) динамическая модалка в EN ---------- */
    await evalJs(cdp, "App.navigate('notes'); NC.ui.render('notes', true);");
    await sleep(200);
    await evalJs(cdp, "var c = document.querySelector('#note-cards .note-card'); if (c) c.click();");
    await sleep(250);
    await evalJs(cdp, "document.getElementById('note-del').click()");
    await waitFor(cdp, "!!document.querySelector('#modals .modal')");
    await sleep(250);
    const modalEn = JSON.parse(await evalJs(cdp, `(function(){
      var m = document.querySelector('#modals .modal');
      return JSON.stringify({ title: m.querySelector('.modal-title, h3, .title') ? m.querySelector('.modal-title, h3, .title').textContent : '',
        text: m.innerText });
    })()`));
    R.check('EN: динамическая модалка «Move to trash?» с кнопками Cancel / Yes',
      /Move to trash\?/.test(modalEn.text) && /Cancel/.test(modalEn.text) &&
      /You can restore the note from the trash\./.test(modalEn.text) && /Yes/.test(modalEn.text),
      JSON.stringify(modalEn).slice(0, 300));
    await evalJs(cdp, "document.querySelector('#modals .modal .actions button').click()");
    await sleep(200);
    await evalJs(cdp, "if (document.body.classList.contains('editing')) App.handleBack();");
    await sleep(200);

    /* ---------- (6) RU → EN → RU: точное восстановление ---------- */
    await evalJs(cdp, "NC.i18n.apply('ru')");
    await sleep(250);
    const diff = [];
    for (const v of ['notes', 'graph', 'chains', 'sync', 'settings']) {
      await evalJs(cdp, "App.navigate('" + v + "')");
      await sleep(250);
      const now = await evalJs(cdp, "(function(){var e=document.getElementById('view-" + v + "');return e?e.innerText:'';})()");
      if (now !== snapRu[v]) diff.push(v);
    }
    R.check('RU → EN → RU: все разделы вернулись к точному русскому тексту', diff.length === 0, diff.join(','));

    /* ---------- (7) экран блокировки в EN ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await evalJs(cdp, "NC.i18n.apply('en')");
    await sleep(200);
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(400);
    const lkEn = JSON.parse(await evalJs(cdp, `JSON.stringify({
      hint: document.getElementById('lk-hint').textContent,
      go: document.getElementById('lk-go').textContent.trim(),
      forgot: document.getElementById('lk-forgot') ? document.getElementById('lk-forgot').textContent.trim() : '',
      left: JSON.parse(${COLLECT})
    })`));
    R.check('экран блокировки EN: подсказка и кнопка «Sign in» переведены, кириллицы нет',
      /The vault is encrypted/.test(lkEn.hint) && lkEn.go === 'Sign in' && lkEn.left.filter((s) => !allowed(s)).length === 0,
      JSON.stringify(lkEn).slice(0, 400));

    async function tryPw(pw) {
      await nudge(cdp);
      await evalJs(cdp, "document.getElementById('lk-pw').value=" + JSON.stringify(pw) + ";" +
                        "document.getElementById('lk-go').click()");
      await sleep(150);
      await waitFor(cdp, "App._lkBusy === false", 30000);
      await sleep(350); /* даём MutationObserver перевести новый текст */
      return JSON.parse(await evalJs(cdp, `JSON.stringify({
        err: document.getElementById('lk-err').classList.contains('hidden') ? '' : document.getElementById('lk-err').textContent,
        rem: App.pwRemaining(), left: App.pwAttemptsLeft()
      })`));
    }
    let st = await tryPw(WRONG);
    R.check('EN: 1-я ошибка — «Wrong password or key file. Attempts left: 2.»',
      /^Wrong password or key file\./.test(st.err) && /Attempts left: 2\./.test(st.err) && st.rem === 0 && st.left === 2,
      JSON.stringify(st));
    st = await tryPw(WRONG);
    R.check('EN: 2-я ошибка — «Attempts left: 1.»',
      /^Wrong password or key file\./.test(st.err) && /Attempts left: 1\./.test(st.err) && st.rem === 0 && st.left === 1,
      JSON.stringify(st));
    st = await tryPw(WRONG);
    R.check('EN: 3-я ошибка — «Wrong password or key file. Too many failed sign-in attempts. Try again in …»',
      /^Wrong password or key file\./.test(st.err) &&
      /Too many failed sign-in attempts\. Try again in \d+ (s|min)/.test(st.err) && st.rem > 1000,
      JSON.stringify(st));
    /* интервал applyLockout перерисовывает ошибку каждые 250 мс: префикс не должен пропасть */
    await sleep(900);
    const after = JSON.parse(await evalJs(cdp, `JSON.stringify({
      err: document.getElementById('lk-err').textContent,
      dis: document.getElementById('lk-go').disabled && document.getElementById('lk-pw').disabled
    })`));
    R.check('EN: фоновая перерисовка тайм-аута сохраняет префикс «Wrong password or key file.» и блокировку кнопки/поля',
      /^Wrong password or key file\./.test(after.err) && /Too many failed sign-in attempts/.test(after.err) && after.dis === true,
      JSON.stringify(after));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
