/* NoteClean tests — cdp-enter.js (порт 9349, запросы №1 и №2)
 * Enter в полях: экран создания/входа → primary-кнопка; модалки → primary;
 * danger по Enter НЕ подтверждается; st-name → «Сохранить»; поиск → первая
 * находка; заголовок заметки → фокус в текст. Плюс №2 (отступ «Заблокировать»)
 * и №12 (ссылка обратной связи mailto). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9349;
const PW = 'enter-pass-123';
const R = makeReporter('cdp-enter');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pressEnter(cdp) {
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'char', text: '\r', unmodifiedText: '\r' });
  await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-enter-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");

    /* ---------- (1) Enter на экране создания ---------- */
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "';" +
                      "document.getElementById('cr-pw1').focus()");
    await nudge(cdp);
    await pressEnter(cdp);
    await waitFor(cdp, "App.store !== null", 25000);
    R.check('Enter на экране создания создаёт хранилище', true);

    /* ---------- (2) Enter в ст-name сохраняет имя устройства ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(600);
    await evalJs(cdp, "document.getElementById('st-name').value='Тест-ПК';" +
                      "document.getElementById('st-name').focus()");
    await pressEnter(cdp);
    await sleep(900);
    R.check('Enter в #st-name срабатывает как «Сохранить»',
      (await evalJs(cdp, "App.deviceName")) === 'Тест-ПК',
      await evalJs(cdp, "App.deviceName"));

    /* ---------- (3) блок обратной связи (№12, публичная версия без адресов) ---------- */
    const fb = await evalJs(cdp, "document.getElementById('st-feedback') ? document.getElementById('st-feedback').textContent : ''");
    R.check('блок обратной связи без личных адресов (Issues)', fb.indexOf('Issues') >= 0, fb);

    /* ---------- (4) отступ «Заблокировать» (№2) ---------- */
    const pad = await evalJs(cdp, "parseFloat(getComputedStyle(document.getElementById('sidebar')).paddingBottom) || 0");
    R.check('нижний отступ меню ≥18px', pad >= 18, pad + 'px');

    /* ---------- (5) Enter в модалке жмёт primary ---------- */
    await evalJs(cdp, `window.__modalHit = 0;
      window.__m = App.modal({ title: 'Тест Enter', body: '<input id="t-input" value="x">',
        actions: [{ label: 'Отмена' }, { label: 'ОК', primary: true, onClick: function(){ window.__modalHit = 1; } }] });
      document.getElementById('t-input').focus();`);
    await pressEnter(cdp);
    await sleep(400);
    R.check('Enter в модалке нажимает primary-кнопку', (await evalJs(cdp, "window.__modalHit")) === 1);
    R.check('модалка закрылась после primary', await evalJs(cdp, "document.querySelectorAll('.modal-back').length === 0"));

    /* ---------- (6) danger по Enter НЕ подтверждается ---------- */
    await evalJs(cdp, `window.__dangerResolved = false;
      window.__dangerPromise = App.confirm('Опасное?', 'Тест', true);
      window.__dangerPromise.then(function(v){ window.__dangerResolved = (v === true); });
      document.getElementById('modals').querySelector('.modal-back .modal .actions button').focus();
      false`);
    /* фокус на кнопке «Отмена»; Enter должен нажать её, а не «Да» */
    await pressEnter(cdp);
    await sleep(500);
    R.check('danger-кнопка по Enter не подтверждается', (await evalJs(cdp, "window.__dangerResolved")) === false);
    R.check('модалка подтверждения закрыта (Отмена)', await evalJs(cdp, "document.querySelectorAll('.modal-back').length === 0"));

    /* ---------- (7) Enter в поиске открывает первую находку ---------- */
    await evalJs(cdp, "App.navigate('notes')");
    await sleep(400);
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='Поисковая заметка';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));" +
                      "document.getElementById('ed-back').click()");
    await sleep(900);
    await evalJs(cdp, "var s=document.getElementById('notes-search'); s.value='Поисковая';" +
                      "s.dispatchEvent(new Event('input',{bubbles:true})); s.focus()");
    await pressEnter(cdp);
    await sleep(600);
    R.check('Enter в поиске открывает заметку',
      await evalJs(cdp, "document.body.classList.contains('editing')"),
      await evalJs(cdp, "document.getElementById('note-title').value"));

    /* ---------- (8) Enter в заголовке → фокус в текст ---------- */
    await evalJs(cdp, "document.getElementById('note-title').focus()");
    await pressEnter(cdp);
    await sleep(300);
    R.check('Enter в заголовке переводит фокус в текст',
      await evalJs(cdp, "document.activeElement === document.getElementById('note-body')"));
    /* в textarea Enter остаётся переводом строки */
    const before = await evalJs(cdp, "document.getElementById('note-body').value.length");
    await pressEnter(cdp);
    await sleep(300);
    const after = await evalJs(cdp, "document.getElementById('note-body').value.length");
    R.check('в тексте заметки Enter добавляет перевод строки', after > before, before + '→' + after);

    /* ---------- (9) Enter на экране входа ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "';" +
                      "document.getElementById('lk-pw').focus()");
    await pressEnter(cdp);
    await waitFor(cdp, "App.store !== null", 25000);
    R.check('Enter на экране входа выполняет вход',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')"));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
