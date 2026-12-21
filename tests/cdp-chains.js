/* NoteClean tests — cdp-chains.js
 *
 * Проверка запроса «добавь возможность создавать несколько цепочек»:
 *   - «+ Новая» создаёт ещё одну цепочку, а не заменяет текущую;
 *   - у каждой цепочки свои шаги и комментарии;
 *   - переключение, переименование, удаление одной не затрагивает другие;
 *   - «+ Шаг» сразу ставит курсор в комментарий нового шага;
 *   - пауза при вводе комментария не сбрасывает фокус (нет перерисовки);
 *   - цепочки переживают блокировку/разблокировку (сохранение в .nce);
 *   - мобильная раскладка: список → деталь → «← К списку».
 *
 * Запуск: node tests/cdp-chains.js (NOTECLEAN_EXE — Rust-exe, иначе Electron).
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter
} = require('./cdp-lib');

const PORT = 9485;
const PASSWORD = 'test-pass-12345';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const R = makeReporter('cdp-chains');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-chains-'));
  const app = launch({ port: PORT, dataDir });
  let cdp, ws;
  try {
    await sleep(2500);
    ({ cdp, ws } = await connect(PORT));
    const errs = collectErrors(cdp);

    async function mouseClick(sel) {
      const r = await evalJs(cdp, `(function(){
        var e = document.querySelector(${JSON.stringify(sel)});
        if (!e) return null;
        e.scrollIntoView({ block: 'center' });
        var b = e.getBoundingClientRect();
        return JSON.stringify({ x: b.left + b.width / 2, y: b.top + b.height / 2, w: b.width, h: b.height });
      })()`);
      if (!r) throw new Error('нет элемента: ' + sel);
      const p = JSON.parse(r);
      if (p.w <= 0 || p.h <= 0) throw new Error('элемент не виден: ' + sel);
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x, y: p.y, button: 'none' });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x, y: p.y, button: 'left', clickCount: 1 });
      await sleep(250);
    }

    async function chainState() {
      return JSON.parse(await evalJs(cdp, `JSON.stringify({
        n: App.store.listChains().length,
        cards: document.querySelectorAll('#chain-cards .chain-card').length,
        count: document.getElementById('chains-count').textContent,
        titles: App.store.listChains().map(function (c) { return c.title; }),
        steps: App.store.listChains().map(function (c) {
          return { title: c.title, items: (c.items || []).map(function (i) { return i.comment; }) };
        })
      })`));
    }

    /* ---------- создание профиля ---------- */
    await waitFor(cdp, "!!document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')", 20000);
    await evalJs(cdp, `document.getElementById('cr-pw1').value=${JSON.stringify(PASSWORD)};
      document.getElementById('cr-pw2').value=${JSON.stringify(PASSWORD)}; true`);
    await nudge(cdp);
    await mouseClick('#cr-go');
    await waitFor(cdp, "App.store !== null", 30000);

    /* ---------- экран цепочек ---------- */
    await evalJs(cdp, "App.navigate('chains'); true");
    await sleep(400);
    R.check('пустой список: подсказка и кнопка создания видны',
      await evalJs(cdp, `!document.getElementById('chains-empty').classList.contains('hidden') &&
        !document.getElementById('btn-new-chain-empty').classList.contains('hidden')`));

    /* ---------- создаём три цепочки, как пользователь ---------- */
    const titles = ['Расследование №1', 'Проверка связей', 'Хронология'];
    for (let i = 0; i < titles.length; i++) {
      await mouseClick('#btn-new-chain');
      const st = await evalJs(cdp, `JSON.stringify({
        n: App.store.listChains().length,
        active: document.activeElement && document.activeElement.id,
        sel: [document.getElementById('chain-title').selectionStart, document.getElementById('chain-title').selectionEnd],
        val: document.getElementById('chain-title').value
      })`);
      const s = JSON.parse(st);
      R.check(`«+ Новая» #${i + 1}: создана ещё одна цепочка (${i + 1})`, s.n === i + 1, st);
      R.check(`«+ Новая» #${i + 1}: курсор в названии, текст выделен`,
        s.active === 'chain-title' && s.sel[0] === 0 && s.sel[1] === s.val.length, st);
      await cdp.send('Input.insertText', { text: titles[i] });
      await sleep(120);

      for (let k = 0; k < 2; k++) {
        await mouseClick('#chain-add-item');
        const focus = await evalJs(cdp, `(function () {
          var a = document.activeElement;
          var tas = document.querySelectorAll('#chain-items textarea');
          return JSON.stringify({
            tag: a && a.tagName, inItems: !!(a && document.getElementById('chain-items').contains(a)),
            isLast: !!(a && tas.length && a === tas[tas.length - 1]), count: tas.length
          });
        })()`);
        const f = JSON.parse(focus);
        R.check(`шаг ${i + 1}.${k + 1}: «+ Шаг» ставит курсор в комментарий нового шага`,
          f.tag === 'TEXTAREA' && f.inItems && f.isLast, focus);
        await cdp.send('Input.insertText', { text: 'шаг ' + (i + 1) + '.' + (k + 1) });
        await sleep(120);
      }
      await evalJs(cdp, "document.activeElement && document.activeElement.blur(); true");
      await sleep(200);
    }

    const st3 = await chainState();
    R.check('в списке три цепочки и три карточки', st3.n === 3 && st3.cards === 3, JSON.stringify(st3));
    R.check('счётчик в заголовке показывает 3', st3.count.indexOf('3') >= 0, st3.count);
    R.check('у каждой цепочки свои два шага',
      st3.steps.length === 3 && st3.steps.every((x) => x.items.length === 2) &&
      new Set(st3.steps.map((x) => x.items[0])).size === 3, JSON.stringify(st3.steps));

    /* ---------- переключение между цепочками ---------- */
    const id1 = await evalJs(cdp, "App.store.listChains().filter(function(c){return c.title==='Расследование №1';})[0].id");
    await mouseClick('.chain-card[data-chain-id="' + id1 + '"]');
    const switched = await evalJs(cdp, `JSON.stringify({
      title: document.getElementById('chain-title').value,
      active: document.querySelector('#chain-cards .chain-card.active .t').textContent,
      items: Array.prototype.map.call(document.querySelectorAll('#chain-items textarea'), function (t) { return t.value; }),
      view: !document.getElementById('chain-view').classList.contains('hidden')
    })`);
    const sw = JSON.parse(switched);
    R.check('клик по карточке открывает именно эту цепочку',
      sw.title === 'Расследование №1' && sw.active === 'Расследование №1' && sw.view, switched);
    R.check('в детали — шаги выбранной цепочки', sw.items.length === 2 && sw.items[0] === 'шаг 1.1' && sw.items[1] === 'шаг 1.2', switched);

    /* ---------- переименование не меняет порядок и не трогает шаги ---------- */
    const orderBefore = await evalJs(cdp, "JSON.stringify(App.store.listChains().map(function(c){return c.id;}))");
    await mouseClick('#chain-title');
    await evalJs(cdp, "document.getElementById('chain-title').select(); true");
    await cdp.send('Input.insertText', { text: 'Расследование №1 (утро)' });
    await sleep(300);
    await evalJs(cdp, "document.activeElement && document.activeElement.blur(); true");
    await sleep(200);
    const renamed = JSON.parse(await evalJs(cdp, `JSON.stringify({
      ids: App.store.listChains().map(function (c) { return c.id; }),
      order: App.store.listChains().map(function (c) { return c.title; }),
      card: Array.prototype.map.call(document.querySelectorAll('#chain-cards .chain-card .t'), function (e) { return e.textContent; }),
      items: App.store.listChains().filter(function (c) { return c.title === 'Расследование №1 (утро)'; })[0].items.map(function (i) { return i.comment; })
    })`));
    R.check('переименование обновляет карточку и не теряет шаги',
      renamed.order.indexOf('Расследование №1 (утро)') >= 0 &&
      renamed.card.indexOf('Расследование №1 (утро)') >= 0 &&
      renamed.items.length === 2, JSON.stringify(renamed));
    R.check('порядок карточек не «прыгает» при редактировании (id в том же порядке)',
      orderBefore === JSON.stringify(renamed.ids),
      orderBefore + ' -> ' + JSON.stringify(renamed.ids));

    /* ---------- фокус в комментарии не теряется после паузы ---------- */
    await mouseClick('#chain-add-item');
    await cdp.send('Input.insertText', { text: 'третий шаг — медленно' });
    await sleep(900);
    const focusKept = await evalJs(cdp, `JSON.stringify({
      tag: document.activeElement && document.activeElement.tagName,
      inItems: !!(document.activeElement && document.getElementById('chain-items').contains(document.activeElement)),
      value: document.querySelectorAll('#chain-items textarea')[2].value,
      items: App.store.getChain(NC.chains.openId()).items.length
    })`);
    const fk = JSON.parse(focusKept);
    R.check('пауза при вводе комментария не сбрасывает фокус и текст',
      fk.tag === 'TEXTAREA' && fk.inItems && fk.value === 'третий шаг — медленно' && fk.items === 3, focusKept);
    await evalJs(cdp, "document.activeElement && document.activeElement.blur(); true");
    await sleep(300);

    /* ---------- сохранение: блокировка → разблокировка ---------- */
    await evalJs(cdp, "App.lock().then(function(){ return true; })");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')", 15000);
    await nudge(cdp);
    await evalJs(cdp, `document.getElementById('lk-pw').value=${JSON.stringify(PASSWORD)}; true`);
    await mouseClick('#lk-go');
    await waitFor(cdp, "App.store !== null", 30000);
    await evalJs(cdp, "App.navigate('chains'); true");
    await sleep(500);
    const afterReload = await chainState();
    R.check('после блокировки/разблокировки все три цепочки на месте',
      afterReload.n === 3 && afterReload.cards === 3, JSON.stringify(afterReload));
    R.check('шаги всех цепочек сохранились',
      afterReload.steps.length === 3 && afterReload.steps.every((x) => x.items.length >= 2), JSON.stringify(afterReload.steps));

    /* ---------- удаление одной цепочки ---------- */
    const delId = await evalJs(cdp, "App.store.listChains().filter(function(c){return c.title==='Проверка связей';})[0].id");
    await mouseClick('.chain-card[data-chain-id="' + delId + '"]');
    await mouseClick('#chain-del');
    await waitFor(cdp, "!!document.querySelector('#modals .modal-back:last-child .actions button:last-child')", 5000);
    await mouseClick('#modals .modal-back:last-child .actions button:last-child');
    await sleep(500);
    const afterDel = await chainState();
    R.check('удаление одной цепочки оставляет две другие',
      afterDel.n === 2 && afterDel.cards === 2 &&
      afterDel.titles.indexOf('Проверка связей') < 0, JSON.stringify(afterDel));
    R.check('шаги оставшихся цепочек не пострадали',
      afterDel.steps.every((x) => x.items.length >= 2), JSON.stringify(afterDel.steps));

    /* ---------- мобильная раскладка ---------- */
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
    await evalJs(cdp, "document.body.classList.add('android'); window.dispatchEvent(new Event('resize')); true");
    await sleep(400);
    await evalJs(cdp, "if (document.body.classList.contains('editing')) document.getElementById('ch-back').click(); true");
    await sleep(300);
    const mobList = JSON.parse(await evalJs(cdp, `JSON.stringify({
      cards: document.querySelectorAll('#chain-cards .chain-card').length,
      list: getComputedStyle(document.querySelector('.chains-list')).display,
      detail: getComputedStyle(document.querySelector('.chains-detail')).display,
      btn: document.getElementById('btn-new-chain').getBoundingClientRect().height
    })`));
    R.check('мобильная раскладка: список цепочек виден, карточки на месте',
      mobList.cards === 2 && mobList.list !== 'none' && mobList.detail === 'none' && mobList.btn > 20,
      JSON.stringify(mobList));
    await mouseClick('#chain-cards .chain-card');
    await sleep(400);
    const mobDetail = JSON.parse(await evalJs(cdp, `JSON.stringify({
      editing: document.body.classList.contains('editing'),
      list: getComputedStyle(document.querySelector('.chains-list')).display,
      detail: getComputedStyle(document.querySelector('.chains-detail')).display,
      back: document.getElementById('ch-back').getBoundingClientRect().height
    })`));
    R.check('мобильная раскладка: карточка открывает деталь, список скрыт',
      mobDetail.editing && mobDetail.list === 'none' && mobDetail.detail !== 'none' && mobDetail.back > 20,
      JSON.stringify(mobDetail));
    await mouseClick('#ch-back');
    await sleep(300);
    R.check('мобильная раскладка: «← К списку» возвращает к списку',
      await evalJs(cdp, `!document.body.classList.contains('editing') &&
        getComputedStyle(document.querySelector('.chains-detail')).display === 'none'`));
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await evalJs(cdp, "document.body.classList.remove('android'); true");

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 400));
    ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e && e.stack || String(e));
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  const pass = R.summary();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
