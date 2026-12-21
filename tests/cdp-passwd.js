/* NoteClean tests — cdp-passwd.js (порт 9360, смена пароля)
 * Панель «Смена пароля»: валидация, индикатор надёжности, подтверждение,
 * перешифровка заголовка; после перезагрузки старый пароль не работает,
 * новый открывает те же данные. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9360;
const OLD = 'star-pass-123';
const NEW = 'novyi-pass-456';
const R = makeReporter('cdp-passwd');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const setPw = (cdp, o, n, n2) => evalJs(cdp,
  "document.getElementById('st-old-pw').value=" + JSON.stringify(o) + ";" +
  "document.getElementById('st-new-pw').value=" + JSON.stringify(n) + ";" +
  "document.getElementById('st-new-pw2').value=" + JSON.stringify(n2) + ";" +
  "document.getElementById('st-new-pw2').dispatchEvent(new Event('input',{bubbles:true}))");

const errText = (cdp) => evalJs(cdp, "document.getElementById('st-err').classList.contains('hidden') ? '' : document.getElementById('st-err').textContent");

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-passwd-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + OLD + "';" +
                      "document.getElementById('cr-pw2').value='" + OLD + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* заметка, которая должна пережить смену пароля */
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='Секрет';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(900);

    /* ---------- (1) панель ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(500);
    const panel = await evalJs(cdp, `(function(){
      var t = '';
      document.querySelectorAll('#view-settings .panel').forEach(function(p){
        if (/Смена пароля/.test(p.innerText)) t = p.innerText;
      });
      return t;
    })()`);
    R.check('панель «Смена пароля» есть', /Смена пароля/.test(panel), panel.slice(0, 60));
    R.check('кнопка называется «Сменить пароль»',
      (await evalJs(cdp, "document.getElementById('st-apply-sec').textContent.trim()")) === 'Сменить пароль');
    R.check('подсказка про перешифровку Argon2id',
      /Argon2id/.test(panel) && /AES-256-GCM/.test(panel));

    /* ---------- (2) валидация ---------- */
    await setPw(cdp, '', NEW, NEW);
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await sleep(300);
    R.check('пустой текущий пароль отклонён', /текущий пароль/i.test(await errText(cdp)), await errText(cdp));

    await setPw(cdp, OLD, 'short', 'short');
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await sleep(300);
    R.check('короткий новый пароль отклонён', /минимум 8/.test(await errText(cdp)), await errText(cdp));

    await setPw(cdp, OLD, NEW, NEW + 'x');
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await sleep(300);
    R.check('несовпадение повторов отклонено', /не совпадают/.test(await errText(cdp)), await errText(cdp));

    await setPw(cdp, OLD, OLD, OLD);
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await sleep(300);
    R.check('новый = текущему отклонён', /совпадает с текущим/.test(await errText(cdp)), await errText(cdp));

    /* ---------- (3) индикатор надёжности ---------- */
    await evalJs(cdp, "var i=document.getElementById('st-new-pw'); i.value='abc'; i.dispatchEvent(new Event('input',{bubbles:true}))");
    R.check('слабый пароль: «Слишком короткий»',
      /Слишком короткий/.test(await evalJs(cdp, "document.getElementById('st-pw-strength').textContent")),
      await evalJs(cdp, "document.getElementById('st-pw-strength').textContent"));
    await evalJs(cdp, "var i=document.getElementById('st-new-pw'); i.value=" + JSON.stringify(NEW) + "; i.dispatchEvent(new Event('input',{bubbles:true}))");
    R.check('сильный пароль: «Хороший»/«Отличный»',
      /Хороший|Отличный/.test(await evalJs(cdp, "document.getElementById('st-pw-strength').textContent")),
      await evalJs(cdp, "document.getElementById('st-pw-strength').textContent"));

    /* ---------- (4) подтверждение и перешифровка ---------- */
    await setPw(cdp, OLD, NEW, NEW);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await waitFor(cdp, "document.querySelector('.modal-back') !== null");
    const mtxt = await evalJs(cdp, "document.querySelector('.modal-back .modal').innerText");
    R.check('модалка «Сменить пароль?» с предупреждением',
      /Сменить пароль\?/.test(mtxt) && /перешифрованы/.test(mtxt), mtxt.slice(0, 70));

    /* отмена не меняет пароль */
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /^Отмена$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await sleep(500);
    R.check('отмена не трогает хранилище', await evalJs(cdp, "!document.getElementById('st-apply-sec').disabled"));

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await waitFor(cdp, "document.querySelector('.modal-back') !== null");
    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /^Да$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await waitFor(cdp, "Array.from(document.querySelectorAll('#toasts .toast')).some(function(t){return /Пароль обновлён/.test(t.textContent)})", 15000);
    R.check('тост «Пароль обновлён»', true);
    R.check('поля очищены после смены',
      await evalJs(cdp, "document.getElementById('st-old-pw').value === '' && document.getElementById('st-new-pw').value === '' && document.getElementById('st-new-pw2').value === ''"));
    R.check('в журнале запись о смене пароля',
      await evalJs(cdp, "(App.store.get('actionLog')||[]).map(function(e){return e.text}).join('|').indexOf('Пароль/файл-ключ обновлены') >= 0"));
    R.check('заметка на месте после смены',
      await evalJs(cdp, "App.store.listNotes().some(function(n){return n.title === 'Секрет'})"));
    await sleep(1200);

    /* ---------- (5) перезагрузка: старый не работает, новый работает ---------- */
    await cdp.send('Page.reload');
    await sleep(3200);
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')", 20000);
    await sleep(3600);

    R.check('поле пароля на экране блокировки маскируется (type=password, без кнопок показа)',
      await evalJs(cdp, "document.getElementById('lk-pw').type === 'password' && " +
        "document.querySelectorAll('button.pw-toggle,[data-pw-toggle],.pw-reveal,.toggle-password').length === 0"));

    await evalJs(cdp, "document.getElementById('lk-pw').value='" + OLD + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await sleep(2200);
    R.check('старый пароль после перезагрузки не подходит',
      /Неверный пароль/.test(await evalJs(cdp, "document.getElementById('lk-err').textContent")),
      await evalJs(cdp, "document.getElementById('lk-err').textContent"));
    R.check('приложение осталось заблокированным',
      await evalJs(cdp, "document.getElementById('app').classList.contains('hidden') && !App.store"));

    await evalJs(cdp, "document.getElementById('lk-pw').value='" + NEW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(600);
    R.check('новый пароль открывает хранилище',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')"));
    R.check('данные на месте после смены пароля',
      await evalJs(cdp, "App.store.listNotes().some(function(n){return n.title === 'Секрет'})"),
      await evalJs(cdp, "JSON.stringify(App.store.listNotes().map(function(n){return n.title}))"));

    /* поле пароля в модалке удаления профиля тоже маскируется */
    await evalJs(cdp, "App.navigate('settings')");
    await sleep(300);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('st-del-profile').click()");
    await waitFor(cdp, "!!document.getElementById('del-pw')", 8000);
    const delMask = JSON.parse(await evalJs(cdp, `JSON.stringify({
      type: document.getElementById('del-pw').type,
      toggles: document.querySelectorAll('button.pw-toggle,[data-pw-toggle],.pw-reveal,.toggle-password,[data-show-password]').length,
      pwCount: document.querySelectorAll('#modals input[type="password"]').length,
      otherText: document.querySelectorAll('#modals input:not([type="password"]):not([type="file"])').length
    })`));
    R.check('модалка удаления профиля: поле пароля type=password, без кнопок показа',
      delMask.type === 'password' && delMask.toggles === 0 && delMask.pwCount === 1 && delMask.otherText === 0,
      JSON.stringify(delMask));
    await evalJs(cdp, `(function () {
      var b = Array.prototype.slice.call(document.querySelectorAll('#modals .modal .actions button'))
        .filter(function (x) { return /^Отмена$/.test(x.textContent.trim()); })[0];
      if (b) b.click();
      return !!b;
    })()`);
    await sleep(300);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
