/* NoteClean tests — cdp-order.js (порт 9374, перемещение карточек заметок)
 *  - у карточек #note-cards есть data-id; порядок по умолчанию — свежие сверху;
 *  - перетаскивание мышью (CDP mouse events): карточка C на нижнюю половину A →
 *    [B, A, C]; новый порядок в App.store.listNotes() и set:notesOrder;
 *  - после перетаскивания click не открывает заметку (редактор не открыт);
 *  - порядок переживает блокировку/разблокировку (App.lock → вход);
 *  - закреплённые всегда сверху (pin A → A первая, открепление возвращает порядок);
 *  - новая заметка D появляется сверху непорядоченных; перетаскивание D вниз → [B, A, C, D];
 *  - перетаскивание в отфильтрованном по папке списке меняет только места видимых
 *    заметок (скрытые остаются на своих позициях);
 *  - в архиве перетаскивание выключено;
 *  - касание: долгое нажатие (≈420 мс) + перетаскивание (CDP touch events) тоже
 *    переставляет карточку; короткий свайп — прокрутка, порядок не меняется;
 *  - CONSOLE_ERRORS пуст. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9374;
const PW = 'order-pass-12345';
const R = makeReporter('cdp-order');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-order-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);
  const q = (expr) => ev(expr).then((s) => JSON.parse(s));
  const titles = () => q("JSON.stringify(Array.from(document.querySelectorAll('#note-cards .note-card')).map(function(c){var t=c.querySelector('.t');return t?t.textContent.trim():'';}))");
  const ids = () => q("JSON.stringify(Array.from(document.querySelectorAll('#note-cards .note-card')).map(function(c){return c.getAttribute('data-id');}))");
  const stOrder = () => q("JSON.stringify({list:App.store.listNotes().map(function(n){return n.title;}),ord:App.store.get('notesOrder',null),editing:document.body.classList.contains('editing')})");
  const rects = () => q("JSON.stringify(Array.from(document.querySelectorAll('#note-cards .note-card')).map(function(c){var r=c.getBoundingClientRect();return {id:c.getAttribute('data-id'),t:c.querySelector('.t').textContent.trim(),l:r.left,tp:r.top,w:r.width,h:r.height,cx:r.left+r.width/2,cy:r.top+r.height/2};}))");
  async function mouseDrag(from, to, steps) {
    steps = steps || 8;
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.cx, y: from.cy, button: 'none' });
    await sleep(60);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.cx, y: from.cy, button: 'left', buttons: 1, clickCount: 1 });
    await sleep(60);
    for (let i = 1; i <= steps; i++) {
      const x = from.cx + (to.x - from.cx) * i / steps;
      const y = from.cy + (to.y - from.cy) * i / steps;
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
      await sleep(25);
    }
    await sleep(80);
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', buttons: 0, clickCount: 1 });
    await sleep(250);
  }
  async function touchDrag(from, to, holdMs, steps) {
    steps = steps || 8;
    const pt = (x, y) => [{ x, y, id: 1 }];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(from.cx, from.cy) });
    await sleep(holdMs);
    for (let i = 1; i <= steps; i++) {
      const x = from.cx + (to.x - from.cx) * i / steps;
      const y = from.cy + (to.y - from.cy) * i / steps;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(x, y) });
      await sleep(30);
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(300);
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

    /* три заметки A, B, C (C создана последней → сверху) */
    await ev(`(async function(){
      App.store.createNote({title:'A', body:'alpha'});
      await new Promise(function(r){setTimeout(r, 30);});
      App.store.createNote({title:'B', body:'beta'});
      await new Promise(function(r){setTimeout(r, 30);});
      App.store.createNote({title:'C', body:'gamma'});
      App.save(true);
      App.navigate('notes'); NC.ui.render('notes', true);
      return true;
    })()`);
    await sleep(400);
    const idMap = JSON.parse(await ev("JSON.stringify((function(){var m={};App.store.listNotes().forEach(function(n){m[n.title]=n.id;});return m;})())"));
    R.check('карточки имеют data-id; исходный порядок — свежие сверху [C, B, A]',
      JSON.stringify(await titles()) === JSON.stringify(['C', 'B', 'A']) &&
      JSON.stringify(await ids()) === JSON.stringify([idMap.C, idMap.B, idMap.A]), JSON.stringify(await titles()));

    /* ================= (1) мышью: C → нижняя половина A ================= */
    let rs = await rects();
    const rc = rs.find((r) => r.t === 'C'), ra = rs.find((r) => r.t === 'A');
    await mouseDrag(rc, { x: ra.cx, y: ra.tp + ra.h * 0.8 });
    let t = await titles();
    let so = await stOrder();
    R.check('drag мышью: C переставлена после A → [B, A, C]; список хранилища и notesOrder совпадают',
      JSON.stringify(t) === JSON.stringify(['B', 'A', 'C']) &&
      JSON.stringify(so.list) === JSON.stringify(['B', 'A', 'C']) &&
      JSON.stringify(so.ord) === JSON.stringify([idMap.B, idMap.A, idMap.C]), JSON.stringify({ t, so }));
    R.check('после перетаскивания click не открыл заметку (редактор не активен)', so.editing === false, JSON.stringify(so.editing));

    /* ================= (2) порядок переживает блокировку ================= */
    await ev('App.save(true)'); await sleep(500);
    await ev('App.lock(false)');
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 25000);
    await sleep(250);
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(400);
    await ev("App.navigate('notes'); NC.ui.render('notes', true);"); await sleep(350);
    R.check('после блокировки/входа порядок сохранён: [B, A, C]', JSON.stringify(await titles()) === JSON.stringify(['B', 'A', 'C']), JSON.stringify(await titles()));

    /* ================= (3) закреплённые сверху ================= */
    await ev("App.store.updateNote(" + JSON.stringify(idMap.A) + ", {pinned:1}); App.save(true); NC.ui.render('notes', true);"); await sleep(350);
    R.check('закреплённая A — первая, несмотря на notesOrder: [▪ A, B, C]', JSON.stringify(await titles()) === JSON.stringify(['▪ A', 'B', 'C']), JSON.stringify(await titles()));
    await ev("App.store.updateNote(" + JSON.stringify(idMap.A) + ", {pinned:0}); App.save(true); NC.ui.render('notes', true);"); await sleep(350);
    R.check('открепление A возвращает ручной порядок: [B, A, C]', JSON.stringify(await titles()) === JSON.stringify(['B', 'A', 'C']), JSON.stringify(await titles()));

    /* ================= (4) новая заметка D — сверху непорядоченных ================= */
    await ev("App.store.createNote({title:'D', body:'delta'}); App.save(true); NC.ui.render('notes', true);"); await sleep(400);
    const idD = (await q("JSON.stringify((function(){var n=App.store.listNotes().filter(function(x){return x.title==='D';})[0];return n?n.id:'';})())"));
    R.check('новая заметка D встаёт над упорядоченными: [D, B, A, C]', JSON.stringify(await titles()) === JSON.stringify(['D', 'B', 'A', 'C']), JSON.stringify(await titles()));
    rs = await rects();
    const rd = rs.find((r) => r.t === 'D'), rc2 = rs.find((r) => r.t === 'C');
    await mouseDrag(rd, { x: rc2.cx, y: rc2.tp + rc2.h * 0.8 });
    t = await titles(); so = await stOrder();
    R.check('drag D вниз после C → [B, A, C, D]; notesOrder = все четыре id', JSON.stringify(t) === JSON.stringify(['B', 'A', 'C', 'D']) &&
      JSON.stringify(so.ord) === JSON.stringify([idMap.B, idMap.A, idMap.C, idD]), JSON.stringify({ t, ord: so.ord }));

    /* ================= (5) фильтр по папке ================= */
    await ev("App.store.updateNote(" + JSON.stringify(idMap.A) + ", {folder:'F'}); App.store.updateNote(" + JSON.stringify(idMap.C) + ", {folder:'F'}); App.save(true); NC.ui.render('notes', true);");
    await sleep(350);
    await ev("(function(){var els=document.querySelectorAll('#folder-list .folder-item');for(var i=0;i<els.length;i++){if(els[i].textContent.indexOf('F')>=0){els[i].click();return true;}}return false;})()");
    await sleep(350);
    R.check('фильтр по папке F: видны только [A, C] (в порядке notesOrder)', JSON.stringify(await titles()) === JSON.stringify(['A', 'C']), JSON.stringify(await titles()));
    rs = await rects();
    const ra2 = rs.find((r) => r.t === 'A'), rc3 = rs.find((r) => r.t === 'C');
    await mouseDrag(rc3, { x: ra2.cx, y: ra2.tp + ra2.h * 0.2 }); /* верхняя половина A → перед A */
    t = await titles(); so = await stOrder();
    R.check('drag в фильтре: видимые [C, A]; полный порядок [B, C, A, D] (скрытые B и D остались на местах)',
      JSON.stringify(t) === JSON.stringify(['C', 'A']) &&
      JSON.stringify(so.ord) === JSON.stringify([idMap.B, idMap.C, idMap.A, idD]), JSON.stringify({ t, ord: so.ord }));
    await ev("(function(){var els=document.querySelectorAll('#folder-list .folder-item');for(var i=0;i<els.length;i++){if(els[i].textContent.indexOf('Все заметки')===0){els[i].click();return true;}}return false;})()");
    await sleep(350);
    R.check('снятие фильтра («Все заметки»): общий список [B, C, A, D]', JSON.stringify(await titles()) === JSON.stringify(['B', 'C', 'A', 'D']), JSON.stringify(await titles()));
    await ev("App.store.updateNote(" + JSON.stringify(idMap.A) + ", {folder:''}); App.store.updateNote(" + JSON.stringify(idMap.C) + ", {folder:''}); App.save(true); NC.ui.render('notes', true);"); await sleep(300);

    /* ================= (6) в архиве перетаскивание выключено ================= */
    await ev("App.store.archiveNote(" + JSON.stringify(idMap.C) + "); App.store.archiveNote(" + JSON.stringify(idD) + "); App.save(true); NC.ui.render('notes', true);"); await sleep(350);
    const ordBeforeArch = await q("JSON.stringify(App.store.get('notesOrder', null))");
    await ev("document.getElementById('folder-archive').click()"); await sleep(350);
    const tArchBefore = await titles();
    rs = await rects();
    const lastA = rs[rs.length - 1], firstA = rs[0];
    if (rs.length >= 2) await mouseDrag(lastA, { x: firstA.cx, y: firstA.tp + firstA.h * 0.2 });
    const tArchAfter = await titles();
    const ordAfterArch = await q("JSON.stringify(App.store.get('notesOrder', null))");
    R.check('в архиве drag не меняет ни порядок карточек, ни notesOrder',
      JSON.stringify(tArchBefore) === JSON.stringify(tArchAfter) && JSON.stringify(ordBeforeArch) === JSON.stringify(ordAfterArch),
      JSON.stringify({ before: tArchBefore, after: tArchAfter }));
    await ev("App.store.unarchiveNote(" + JSON.stringify(idMap.C) + "); App.store.unarchiveNote(" + JSON.stringify(idD) + "); App.save(true);"); await sleep(200);
    await ev("document.getElementById('folder-archive').click()"); await sleep(300);
    await ev("NC.ui.render('notes', true)"); await sleep(300);
    R.check('после выхода из архива список снова [B, C, A, D]', JSON.stringify(await titles()) === JSON.stringify(['B', 'C', 'A', 'D']), JSON.stringify(await titles()));

    /* ================= (7) касание: долгое нажатие + перетаскивание ================= */
    await ev("window.__touchSupport = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);");
    rs = await rects();
    const rb = rs.find((r) => r.t === 'B'), rd2 = rs.find((r) => r.t === 'D');
    const beforeTouch = await titles();
    /* короткий свайп по D — это прокрутка/не drag: порядок не меняется */
    await touchDrag(rd2, { x: rb.cx, y: rb.tp + rb.h * 0.2 }, 60, 8);
    const afterShort = await titles();
    R.check('касание: короткий свайп (< 420 мс) не переставляет карточки', JSON.stringify(afterShort) === JSON.stringify(beforeTouch), JSON.stringify({ beforeTouch, afterShort }));
    /* долгое нажатие (520 мс) + перетаскивание D на верхнюю половину B → D перед B */
    rs = await rects();
    const rb2 = rs.find((r) => r.t === 'B'), rd3 = rs.find((r) => r.t === 'D');
    await touchDrag(rd3, { x: rb2.cx, y: rb2.tp + rb2.h * 0.2 }, 560, 10);
    const tTouch = await titles();
    const soTouch = await stOrder();
    R.check('касание: долгое нажатие + перенос D перед B → [D, B, C, A] и в notesOrder',
      JSON.stringify(tTouch) === JSON.stringify(['D', 'B', 'C', 'A']) &&
      JSON.stringify(soTouch.ord) === JSON.stringify([idD, idMap.B, idMap.C, idMap.A]), JSON.stringify({ tTouch, ord: soTouch.ord }));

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
