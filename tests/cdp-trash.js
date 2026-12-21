/* NoteClean tests — cdp-trash.js (порт 9348, запрос №6)
 * Баг «заметка в корзине не удаляется, а становится пустой»:
 *  - «Удалить навсегда» убирает карточку, счётчик (0), пустое состояние;
 *  - в хранилище остаётся tombstone {del:1, tomb:1} без title/body;
 *  - повторное удаление — no-op (getNote/listTrash не отдают tombstone);
 *  - модалки не зависают. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9348;
const PW = 'trash-pass-123';
const R = makeReporter('cdp-trash');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-trash-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* ---------- заметка → корзина ---------- */
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='На удаление';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));" +
                      "document.getElementById('note-body').value='Текст, который исчезнет';" +
                      "document.getElementById('note-body').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(900);
    R.check('заметка создана и сохранена', await evalJs(cdp, "App.store.listNotes().length === 1"));

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('note-del').click()");
    await waitFor(cdp, "document.querySelector('.modal-back') !== null");
    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /^Да$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await sleep(900);
    R.check('после «В корзину» заметок нет, в корзине 1',
      await evalJs(cdp, "App.store.listNotes().length === 0 && App.store.listTrash().length === 1"));

    await evalJs(cdp, "document.getElementById('folder-trash').click()");
    await sleep(500);
    R.check('счётчик корзины (1)', (await evalJs(cdp, "document.getElementById('trash-count').textContent")) === '(1)');
    R.check('карточка в корзине видна', await evalJs(cdp, "document.querySelectorAll('#note-cards .note-card').length === 1"));

    /* ---------- «Удалить навсегда» ---------- */
    await evalJs(cdp, "document.querySelector('#note-cards .note-card').click()");
    await waitFor(cdp, "document.querySelector('.modal-back') !== null");
    const txt1 = await evalJs(cdp, "document.querySelector('.modal-back .modal').innerText");
    R.check('модалка «Заметка в корзине»', /Заметка в корзине/.test(txt1), txt1.slice(0, 60));

    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /Удалить навсегда/.test(x.textContent)})[0];
      if (b) b.click();
    })()`);
    await sleep(700);
    const confirmTxt = await evalJs(cdp, "document.querySelector('.modal-back .modal') ? document.querySelector('.modal-back .modal').innerText : ''");
    R.check('подтверждение «Удалить навсегда?»', /Удалить навсегда\?/.test(confirmTxt), confirmTxt.slice(0, 60));

    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /^Да$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await sleep(1200);

    R.check('карточка исчезла из корзины', await evalJs(cdp, "document.querySelectorAll('#note-cards .note-card').length === 0"));
    R.check('счётчик корзины (0)', (await evalJs(cdp, "document.getElementById('trash-count').textContent")) === '(0)');
    R.check('пустое состояние показано', await evalJs(cdp, "!document.getElementById('notes-empty').classList.contains('hidden')"));
    R.check('listTrash пуст, getNote не отдаёт запись',
      await evalJs(cdp, "App.store.listTrash().length === 0 && App.store.listNotes().length === 0"));

    const raw = await evalJs(cdp, "JSON.stringify(App.store.vault.byType('note'))");
    let arr = null;
    try { arr = JSON.parse(raw); } catch (e) { /* ignore */ }
    R.check('в хранилище tombstone (del:1, tomb:1) без title/body',
      !!arr && arr.length === 1 && arr[0].del === 1 && arr[0].tomb === 1 &&
      !arr[0].title && !arr[0].body,
      raw ? raw.slice(0, 160) : 'нет данных');

    R.check('повторный purge — no-op', await evalJs(cdp, "App.store.purgeNote('no-such-id') === false") === true);

    R.check('модалки не зависли', await evalJs(cdp, "document.querySelectorAll('.modal-back').length === 0"));
    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
