/* NoteClean tests — cdp-sheets.js (порт 9376, раздел «Таблицы» — как в Excel)
 *  - таблицы — ОТДЕЛЬНЫЙ раздел (кнопка навигации data-view="sheets"), а не
 *    заметки: в тулбаре заметок нет кнопки таблицы (ровно 10 data-fmt);
 *  - пустой раздел: «Таблиц нет…» + «+ Создать таблицу»; «+ Новая» создаёт
 *    таблицу 8×4 (столбцы A–D, строки 1–8), имя по умолчанию «Новая таблица»;
 *  - переименование (#sheet-title) обновляет запись и карточку списка;
 *  - ввод в ячейки (input) автосохраняется (debounce) в запись t:'sheet'
 *    (data[r][c]); Enter — к ячейке ниже, на последней строке добавляет строку
 *    (как в Excel); «+ Строка/+ Столбец/− Строка/− Столбец» меняют размер,
 *    сохраняя данные;
 *  - формулы (как в Excel): =A1+B1, =SUM(B2:B3), AVERAGE/MIN/MAX/COUNT/
 *    PRODUCT/ROUND/IF/ABS/SQRT, ошибки #DIV/0!/#NAME?/#REF!/#VALUE!/#CIRC!,
 *    при фокусе — исходная формула, без фокуса — результат, живой пересчёт
 *    цепочек, цикл → #CIRC!, исходные формулы хранятся в data;
 *  - таблиц может быть несколько: вторая создаётся «+ Новая», в списке две
 *    карточки, переключение по карточке открывает нужную таблицу с её данными;
 *  - всё переживает блокировку/вход (запись в vault, t='sheet');
 *  - удаление — с подтверждением «Удалить таблицу?», запись получает del=1;
 *  - EN: «Tables»/«Tbl.», заголовок раздела, title кнопок, новая таблица
 *    «New table»; RU возвращается;
 *  - CONSOLE_ERRORS пуст. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9376;
const PW = 'sheets-pass-12345';
const R = makeReporter('cdp-sheets');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-sheets-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);
  const q = (expr) => ev(expr).then((s) => JSON.parse(s));
  async function setCell(rc, val) {
    return ev("(function(){var i=document.querySelector('#sheet-grid input[data-rc=\"" + rc + "\"]'); if(!i) return false; i.focus(); i.value=" + JSON.stringify(val) + "; i.dispatchEvent(new Event('input',{bubbles:true})); return true;})()");
  }
  async function gridInfo() {
    return q(`JSON.stringify((function(){
      var g = document.getElementById('sheet-grid');
      return { cols: Array.prototype.map.call(g.querySelectorAll('.tbl-col'), function (x) { return x.textContent; }),
               rows: Array.prototype.map.call(g.querySelectorAll('.tbl-row'), function (x) { return x.textContent; }),
               cells: g.querySelectorAll('input[data-rc]').length,
               a1: (function(){var i=g.querySelector('input[data-rc="0,0"]');return i?{v:i.value,aria:i.getAttribute('aria-label')}:null;})(),
               viewHidden: document.getElementById('sheet-view').classList.contains('hidden'),
               editing: document.body.classList.contains('editing') };
    })())`);
  }
  async function unlock() {
    await ev('App.lock(false)');
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 25000);
    await sleep(300);
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(400);
  }

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, 'App.store !== null', 25000);
    await sleep(400);

    /* ================= (1) отдельный раздел, не заметки ================= */
    const nav = await q(`JSON.stringify((function(){
      var b = document.querySelector('#sidebar nav button[data-view="sheets"]');
      return { has: !!b, title: b ? b.getAttribute('title') : '', text: b ? b.innerText.trim() : '',
               short: b ? b.querySelector('.nav-label').getAttribute('data-short') : '',
               order: Array.prototype.map.call(document.querySelectorAll('#sidebar nav button'), function (x) { return x.getAttribute('data-view'); }),
               noteFmt: Array.prototype.map.call(document.querySelectorAll('#note-fmt button[data-fmt]'), function (x) { return x.getAttribute('data-fmt'); }),
               view: !!document.getElementById('view-sheets'), titleRow: !!document.getElementById('sheet-title') };
    })())`);
    R.check('«Таблицы» — отдельный раздел: кнопка навигации data-view="sheets" (title «Таблицы», short «Табл.») после «Заметок»; #view-sheets есть',
      nav.has && nav.title === 'Таблицы' && nav.text === 'Таблицы' && nav.short === 'Табл.' && nav.view &&
      JSON.stringify(nav.order) === JSON.stringify(['notes', 'sheets', 'graph', 'chains', 'sync', 'settings']), JSON.stringify(nav));
    R.check('в заметках таблицы НЕТ: тулбар #note-fmt — прежние 10 кнопок без data-fmt="table"',
      JSON.stringify(nav.noteFmt) === JSON.stringify(['bold', 'italic', 'underline', 'strike', 'heading', 'highlight', 'case', 'link', 'image', 'clear']) && nav.noteFmt.indexOf('table') < 0,
      JSON.stringify(nav.noteFmt));

    await ev("document.querySelector('#sidebar nav button[data-view=\"sheets\"]').click()"); await sleep(400);
    const empty1 = await q("JSON.stringify({view:!document.getElementById('view-sheets').classList.contains('hidden'), empty:!document.getElementById('sheets-empty').classList.contains('hidden'), emptyText:document.getElementById('sheets-empty').innerText, hasBtnEmpty:!!document.getElementById('btn-new-sheet-empty'), cards:document.querySelectorAll('#sheet-cards .note-card').length})");
    R.check('пустой раздел: видна заглушка «Таблиц нет. Создайте первую — как лист в Excel.», кнопка «+ Создать таблицу», карточек 0',
      empty1.view && empty1.empty && /Таблиц нет\. Создайте первую — как лист в Excel\./.test(empty1.emptyText) && empty1.hasBtnEmpty && empty1.cards === 0, JSON.stringify(empty1));

    /* ================= (2) создание таблицы: 8×4, сетка как в Excel ================= */
    await ev("document.getElementById('btn-new-sheet').click()"); await sleep(450);
    let g = await gridInfo();
    const s1 = await q("JSON.stringify({list:App.store.listSheets().map(function(s){return {id:s.id,t:s.t,title:s.title,rows:s.rows,cols:s.cols};}), title:document.getElementById('sheet-title').value, cards:Array.prototype.map.call(document.querySelectorAll('#sheet-cards .note-card'),function(c){return c.querySelector('.t').textContent;}), cardX:Array.prototype.map.call(document.querySelectorAll('#sheet-cards .note-card'),function(c){return c.querySelector('.x').textContent;})})");
    R.check('«+ Новая» создаёт таблицу t="sheet" 8×4 с названием «Новая таблица»; карточка в списке с «8 × 4»',
      s1.list.length === 1 && s1.list[0].t === 'sheet' && s1.list[0].rows === 8 && s1.list[0].cols === 4 && s1.list[0].title === 'Новая таблица' &&
      s1.title === 'Новая таблица' && JSON.stringify(s1.cards) === JSON.stringify(['Новая таблица']) && JSON.stringify(s1.cardX) === JSON.stringify(['8 × 4']), JSON.stringify(s1));
    R.check('сетка как в Excel: столбцы A–D, строки 1–8, 32 ячейки, A1 с aria-label «A1», редактор открыт (body.editing)',
      JSON.stringify(g.cols) === JSON.stringify(['A', 'B', 'C', 'D']) && g.rows.length === 8 && g.rows[0] === '1' && g.rows[7] === '8' &&
      g.cells === 32 && g.a1 && g.a1.aria === 'A1' && g.viewHidden === false && g.editing === true, JSON.stringify(g));
    const sheet1Id = s1.list[0].id;

    /* ================= (3) название и ячейки: автосохранение ================= */
    await ev("(function(){var t=document.getElementById('sheet-title'); t.value='Бюджет'; t.dispatchEvent(new Event('input',{bubbles:true})); return true;})()");
    await sleep(250);
    await setCell('0,0', 'Статья'); await setCell('0,1', 'Сумма');
    await setCell('1,0', 'Еда'); await setCell('1,1', '1200');
    await setCell('2,0', 'Транспорт'); await setCell('2,1', '300');
    await sleep(800); /* debounce 400 мс */
    const saved1 = await q("JSON.stringify((function(){var s=App.store.getSheet(" + JSON.stringify(sheet1Id) + "); return {title:s.title, r0:s.data[0].slice(0,2), r1:s.data[1].slice(0,2), r2:s.data[2].slice(0,2), cardT:document.querySelector('#sheet-cards .note-card .t').textContent, cardX:document.querySelector('#sheet-cards .note-card .x').textContent};})())");
    R.check('переименование и ввод в ячейки автосохранились в запись: «Бюджет», Статья/Сумма, Еда/1200, Транспорт/300; карточка показывает «Бюджет» и «8 × 4»',
      saved1.title === 'Бюджет' && JSON.stringify(saved1.r0) === JSON.stringify(['Статья', 'Сумма']) &&
      JSON.stringify(saved1.r1) === JSON.stringify(['Еда', '1200']) && JSON.stringify(saved1.r2) === JSON.stringify(['Транспорт', '300']) &&
      saved1.cardT === 'Бюджет' && saved1.cardX === '8 × 4', JSON.stringify(saved1));

    /* ================= (4) Enter: вниз и добавление строки ================= */
    await ev("(function(){var i=document.querySelector('#sheet-grid input[data-rc=\"0,0\"]'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); return true;})()");
    await sleep(150);
    const ae1 = await ev("document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute('data-rc') : ''");
    R.check('Enter в A1 переводит фокус на A2', ae1 === '1,0', String(ae1));
    await ev("(function(){var i=document.querySelector('#sheet-grid input[data-rc=\"7,0\"]'); i.focus(); i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); return true;})()");
    await sleep(350);
    g = await gridInfo();
    const rowsAfter = await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").rows");
    const ae2 = await ev("document.activeElement && document.activeElement.getAttribute ? document.activeElement.getAttribute('data-rc') : ''");
    R.check('Enter на последней строке (8) добавляет строку 9 (как в Excel) и переводит фокус в A9; данные сохранены',
      rowsAfter === 9 && g.rows.length === 9 && g.rows[8] === '9' && g.cells === 36 && ae2 === '8,0' &&
      (await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").data[1][1]")) === '1200', JSON.stringify({ rowsAfter, ae2, cells: g.cells }));

    /* ================= (5) +/− строка и столбец ================= */
    await ev("document.getElementById('sheet-add-col').click()"); await sleep(300);
    g = await gridInfo();
    R.check('«+ Столбец»: столбцы A–E (5), 9 строк → 45 ячеек; данные сохранены',
      JSON.stringify(g.cols) === JSON.stringify(['A', 'B', 'C', 'D', 'E']) && g.cells === 45 &&
      (await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").data[0][1]")) === 'Сумма', JSON.stringify({ cols: g.cols, n: g.cells }));
    await setCell('0,4', 'Итог'); await sleep(600);
    await ev("document.getElementById('sheet-del-col').click()"); await sleep(300);
    g = await gridInfo();
    R.check('«− Столбец»: столбцы A–D (4), 36 ячеек; данные первых столбцов целы',
      JSON.stringify(g.cols) === JSON.stringify(['A', 'B', 'C', 'D']) && g.cells === 36 &&
      (await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").data[1][0]")) === 'Еда', JSON.stringify({ cols: g.cols, n: g.cells }));
    await ev("document.getElementById('sheet-add-row').click()"); await sleep(300);
    const r10 = await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").rows");
    await ev("document.getElementById('sheet-del-row').click()"); await sleep(300);
    const r9 = await ev("App.store.getSheet(" + JSON.stringify(sheet1Id) + ").rows");
    R.check('«+ Строка» → 10 строк, «− Строка» → снова 9', r10 === 10 && r9 === 9, JSON.stringify({ r10, r9 }));

    /* ================= (5b) формулы (как в Excel) ================= */
    const cellVal = (rc) => ev("document.querySelector('#sheet-grid input[data-rc=\"" + rc + "\"]').value");
    const cellFocus = (rc) => ev("(function(){var i=document.querySelector('#sheet-grid input[data-rc=\"" + rc + "\"]'); i.focus(); return document.activeElement===i;})()");
    async function putF(rc, raw) { await setCell(rc, raw); await cellFocus('8,3'); }
    await ev("document.querySelector('#sheet-formula-hint') && (window.__hint = document.getElementById('sheet-formula-hint').textContent)");
    const hint = await ev("document.getElementById('sheet-formula-hint').textContent");
    R.check('подсказка о формулах под таблицей: =A1+B1, =SUM(A1:A5), =AVERAGE, =ROUND, =IF…, «В ячейке виден результат, формула — при нажатии на ячейку»',
      /Формулы: =A1\+B1, =SUM\(A1:A5\), =AVERAGE\(A1:A5\)/.test(hint) && /ROUND\(A1;2\)/.test(hint) && /IF\(A1>10;1;0\)/.test(hint) && /формула — при нажатии на ячейку/.test(hint), hint.slice(0, 80));
    const formulas = [
      ['0,2', '=SUM(B2:B3)', '1500'], ['1,2', '=AVERAGE(B2:B3)', '750'], ['2,2', '=MIN(B2:B3)', '300'],
      ['3,2', '=MAX(B2:B3)', '1200'], ['4,2', '=COUNT(B2:B3)', '2'], ['5,2', '=PRODUCT(B2:B3)', '360000'],
      ['6,2', '=ROUND(10/3;2)', '3.33'], ['7,2', '=IF(B2>1000;B2;0)', '1200'],
      ['0,3', '=B2+B3*2-(B2/2)', '1200'], ['1,3', '=IF(B3<1000;1;0)', '1'], ['2,3', '=ABS(-5)+SQRT(16)', '9'],
      ['3,3', '=B2/0', '#DIV/0!'], ['4,3', '=UNKNOWN(1)', '#NAME?'], ['5,3', '=Z99', '#REF!'],
      ['6,3', '=A1+1', '#VALUE!'], ['7,3', '=A1', 'Статья']
    ];
    for (const [rc, raw] of formulas) await putF(rc, raw);
    const gotF = {};
    for (const [rc] of formulas) gotF[rc] = await cellVal(rc);
    const badF = formulas.filter(([rc, , exp]) => gotF[rc] !== exp).map(([rc, raw, exp]) => rc + ' ' + raw + ' → ' + gotF[rc] + ' (exp ' + exp + ')');
    R.check('формулы: SUM / AVERAGE / MIN / MAX / COUNT / PRODUCT / ROUND / IF, арифметика + − * / и скобки, ABS/SQRT, ошибки #DIV/0! #NAME? #REF! #VALUE!, ссылка на текст',
      badF.length === 0, badF.join(' | '));
    await cellFocus('0,2');
    const focusedRaw = await cellVal('0,2');
    await cellFocus('8,3');
    const blurredVal = await cellVal('0,2');
    R.check('ячейка с формулой: при фокусе видна исходная формула «=SUM(B2:B3)», без фокуса — результат «1500»',
      focusedRaw === '=SUM(B2:B3)' && blurredVal === '1500', JSON.stringify({ focusedRaw, blurredVal }));
    await putF('8,2', '=C1*2');
    const c9before = await cellVal('8,2');
    await setCell('1,1', '2000'); await sleep(250);
    await cellFocus('8,3'); await sleep(150);
    const live = { c1: await cellVal('0,2'), c9: await cellVal('8,2') };
    R.check('цепочка формул и живой пересчёт: C9=C1*2 (=3000); после смены B2 1200→2000 сразу C1=2300 и C9=4600',
      c9before === '3000' && live.c1 === '2300' && live.c9 === '4600', JSON.stringify({ c9before, live }));
    await setCell('8,0', '=B9'); await cellFocus('8,3');
    await setCell('8,1', '=A9'); await cellFocus('8,3');
    await sleep(150);
    const circ = { a: await cellVal('8,0'), b: await cellVal('8,1') };
    R.check('циклическая ссылка A9=«=B9», B9=«=A9» → обе ячейки показывают #CIRC!', circ.a === '#CIRC!' && circ.b === '#CIRC!', JSON.stringify(circ));

    /* ================= (6) несколько таблиц ================= */
    await ev("document.getElementById('btn-new-sheet').click()"); await sleep(450);
    let two = await q("JSON.stringify({n:App.store.listSheets().length, open:NC.sheets.openId(), cards:document.querySelectorAll('#sheet-cards .note-card').length, activeIdx:Array.prototype.indexOf.call(document.querySelectorAll('#sheet-cards .note-card'), document.querySelector('#sheet-cards .note-card.active'))})");
    const sheet2Id = two.open;
    R.check('«+ Новая» создаёт ВТОРУЮ таблицу: listSheets=2, в списке 2 карточки, открыта новая (title «Новая таблица»)',
      two.n === 2 && sheet2Id && sheet2Id !== sheet1Id && two.cards === 2 && two.activeIdx === 0 &&
      (await ev("document.getElementById('sheet-title').value")) === 'Новая таблица', JSON.stringify(two));
    await setCell('0,0', 'Вторая'); await sleep(700);
    /* переключение на первую по карточке */
    await ev("(function(){var c=document.querySelectorAll('#sheet-cards .note-card'); for(var i=0;i<c.length;i++){ if(c[i].getAttribute('data-sheet-id')===" + JSON.stringify(sheet1Id) + "){ c[i].click(); return true; } } return false;})()");
    await sleep(400);
    const sw = await q("JSON.stringify({open:NC.sheets.openId(), title:document.getElementById('sheet-title').value, a1:document.querySelector('#sheet-grid input[data-rc=\"0,0\"]').value, b2:document.querySelector('#sheet-grid input[data-rc=\"1,1\"]').value, c1:document.querySelector('#sheet-grid input[data-rc=\"0,2\"]').value, rows:document.querySelectorAll('#sheet-grid input[data-rc]').length})");
    R.check('клик по карточке первой таблицы открывает её: «Бюджет», A1=«Статья», B2=«2000», C1 (формула) = «2300», 9×4',
      sw.open === sheet1Id && sw.title === 'Бюджет' && sw.a1 === 'Статья' && sw.b2 === '2000' && sw.c1 === '2300' && sw.rows === 36, JSON.stringify(sw));

    /* ================= (7) сохранение после блокировки ================= */
    await ev("App.save(true)"); await sleep(500);
    await unlock();
    await ev("document.querySelector('#sidebar nav button[data-view=\"sheets\"]').click()"); await sleep(400);
    const after = await q("JSON.stringify({n:App.store.listSheets().length, list:App.store.listSheets().map(function(s){return {id:s.id,t:s.t,title:s.title,rows:s.rows,cols:s.cols,d00:(s.data[0]||[])[0],f02:(s.data[0]||[])[2],f82:(s.data[8]||[])[2],b2:(s.data[1]||[])[1]};}), cards:document.querySelectorAll('#sheet-cards .note-card').length, openAfterUnlock:NC.sheets.openId()})");
    R.check('после блокировки/входа: обе таблицы на месте (t="sheet"); в «Бюджете» хранятся исходные формулы (=SUM(B2:B3), =C1*2) и B2=«2000», вторая с A1=«Вторая»; редактор после входа закрыт',
      after.n === 2 && after.cards === 2 && after.openAfterUnlock === null &&
      after.list.some((s) => s.id === sheet1Id && s.title === 'Бюджет' && s.rows === 9 && s.cols === 4 && s.d00 === 'Статья' && s.f02 === '=SUM(B2:B3)' && s.f82 === '=C1*2' && s.b2 === '2000') &&
      after.list.some((s) => s.id === sheet2Id && s.title === 'Новая таблица' && s.d00 === 'Вторая'), JSON.stringify(after).slice(0, 500));
    await ev("(function(){var c=document.querySelectorAll('#sheet-cards .note-card'); for(var i=0;i<c.length;i++){ if(c[i].getAttribute('data-sheet-id')===" + JSON.stringify(sheet2Id) + "){ c[i].click(); return true; } } return false;})()");
    await sleep(350);

    /* ================= (8) удаление с подтверждением ================= */
    await ev("document.getElementById('sheet-del').click()"); await sleep(350);
    const delModal = await q("JSON.stringify({has:!!document.querySelector('#modals .modal'), title:(document.querySelector('#modals .modal h3')||{}).textContent||'', text:(document.querySelector('#modals .modal')||{}).innerText||'', btns:Array.prototype.map.call(document.querySelectorAll('#modals .modal .actions button'),function(b){return b.textContent.trim();})})");
    R.check('удаление: модалка «Удалить таблицу?» с текстом «Таблица будет удалена безвозвратно.» и кнопками Отмена / Да',
      delModal.has && delModal.title === 'Удалить таблицу?' && /Таблица будет удалена безвозвратно\./.test(delModal.text) &&
      JSON.stringify(delModal.btns) === JSON.stringify(['Отмена', 'Да']), JSON.stringify(delModal).slice(0, 300));
    await ev("(function(){var bs=document.querySelectorAll('#modals .modal .actions button'); if(bs[1]) bs[1].click(); return !!bs[1];})()"); await sleep(400);
    const del = await q("JSON.stringify({n:App.store.listSheets().length, cards:document.querySelectorAll('#sheet-cards .note-card').length, open:NC.sheets.openId(), get:!!App.store.getSheet(" + JSON.stringify(sheet2Id) + "), tomb:(function(){var r=App.store.vault.get(" + JSON.stringify(sheet2Id) + ");return r?!!r.del:null;})(), editing:document.body.classList.contains('editing')})");
    R.check('после «Да»: вторая таблица удалена (listSheets=1, карточек 1, getSheet=null, запись с del=1), редактор закрыт',
      del.n === 1 && del.cards === 1 && del.open === null && del.get === false && del.tomb === true && del.editing === false, JSON.stringify(del));

    /* ================= (9) EN / RU ================= */
    await ev("NC.i18n.apply('en')"); await sleep(400);
    const en1 = await q(`JSON.stringify((function(){
      var b = document.querySelector('#sidebar nav button[data-view="sheets"]');
      return { nav: b.innerText.trim(), short: b.querySelector('.nav-label').getAttribute('data-short'),
               panelTitle: (document.querySelector('#view-sheets .panel-title') || {}).innerText.trim(),
               delTitle: document.getElementById('sheet-del').getAttribute('title'),
               addRow: document.getElementById('sheet-add-row').textContent.trim(),
               hint: document.getElementById('sheet-formula-hint').textContent };
    })())`);
    R.check('EN: навигация «Tables» / «Tbl.», заголовок раздела «Tables», title «Delete table», кнопка «+ Row», подсказка формул «Formulas: … A cell shows the result; click a cell to see its formula.»',
      en1.nav === 'Tables' && en1.short === 'Tbl.' && /^Tables/.test(en1.panelTitle) && en1.delTitle === 'Delete table' && en1.addRow === '+ Row' &&
      /^Formulas: =A1\+B1, =SUM\(A1:A5\)/.test(en1.hint) && /A cell shows the result; click a cell to see its formula\./.test(en1.hint), JSON.stringify(en1).slice(0, 400));
    await ev("document.getElementById('btn-new-sheet').click()"); await sleep(450);
    const enTitle = await ev("document.getElementById('sheet-title').value");
    R.check('EN: новая таблица получает имя «New table»', enTitle === 'New table', enTitle);
    await ev("NC.i18n.apply('ru')"); await sleep(300);
    const ru1 = await q(`JSON.stringify((function(){
      var b = document.querySelector('#sidebar nav button[data-view="sheets"]');
      return { nav: b.innerText.trim(), title: document.getElementById('sheet-title').value,
               delTitle: document.getElementById('sheet-del').getAttribute('title'), hint: document.getElementById('sheet-formula-hint').textContent };
    })())`);
    R.check('RU обратно: «Таблицы», «Удалить таблицу», подсказка «Формулы: …»; имя уже созданной таблицы-данных не переводится',
      ru1.nav === 'Таблицы' && ru1.delTitle === 'Удалить таблицу' && ru1.title === 'New table' && /^Формулы: =A1\+B1/.test(ru1.hint), JSON.stringify(ru1).slice(0, 300));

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
