/* NoteClean tests — cdp-protect.js (запрос №9, порт 9345)
 * Проверка защиты от автоматики:
 *  (1) запуск electron с --remote-debugging-* БЕЗ NOTECLEAN_PROBE/NOTECLEAN_DEV
 *      → отказ (exit 1) до создания окна;
 *  (2) cr-go.click() без human-ввода → отказ, после nudge → создано;
 *  (3) lock → lk-go.click() без nudge → остаётся заблокированным,
 *      после nudge → вход;
 *  (4) st-del-profile после паузы >3 с без ввода → App.lock() + запись
 *      в actionLog, после nudge → вход. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter, waitExit } = require('./cdp-lib');

const PORT = 9345;
const PORT_BLOCKED = 9350;
const PW = 'protect-pass-123';
const R = makeReporter('cdp-protect');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'nc-protect-'));

function mkWin() {
  return new Promise((resolve) => {
    const req = require('http').get({ host: '127.0.0.1', port: PORT, path: '/json/list' }, (res) => {
      let b = '';
      res.on('data', (c) => b += c);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { resolve([]); } });
    });
    req.on('error', () => resolve([]));
    req.end();
  });
}

(async () => {
  /* ---------- (1) отладочные флаги без NOTECLEAN_PROBE → отказ ---------- */
  const blocked = launch({
    port: PORT_BLOCKED,
    env: { NOTECLEAN_PROBE: '' },           /* пусто = флаг не установлен */
    dataDir: freshDir()
  });
  let exitCode = null, errText = '';
  try {
    exitCode = await waitExit(blocked.proc, 25000);
    errText = blocked.out.join('');
  } catch (e) {
    try { blocked.proc.kill(); } catch (e2) { /* ignore */ }
    errText = blocked.out.join('');
  }
  R.check('отладочный флаг без NOTECLEAN_PROBE → exit 1', exitCode === 1, 'exit=' + exitCode);
  R.check('отказ со словом про отладочный флаг', /отладочн/i.test(errText), errText.split('\n')[0]);

  /* ---------- (2–4) основной инстанс ---------- */
  const dataDir = freshDir();
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));
    const allErrs = errs;
    cdp.on('Runtime.exceptionThrown', (p) => allErrs.push('EXC: ' + (p.exceptionDetails.text || '')));

    /* дождаться экрана создания */
    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");

    /* ---------- (2) cr-go без nudge → отказ ---------- */
    await sleep(3600); /* humanOk истекает: mousemove при появлении окна
                        * мог обновить humanAt (trusted-событие) */
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';" +
                      "document.getElementById('cr-pw2').value='" + PW + "';");
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await sleep(1200);
    let st = await evalJs(cdp, "JSON.stringify({vault: !!App.vault, screen: !document.getElementById('scr-create').classList.contains('hidden')})");
    st = JSON.parse(st);
    R.check('cr-go без human-ввода → хранилище НЕ создано', !st.vault && st.screen, JSON.stringify(st));

    /* ---------- (2b) после nudge → создано ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    let ok = await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')");
    R.check('после nudge cr-go → хранилище создано, вход в приложение', ok === true);

    /* ---------- (3) блокировка: lk-go без nudge → отказ ---------- */
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600); /* humanOk истекает (3 с) */
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await sleep(1200);
    st = await evalJs(cdp, "JSON.stringify({app: !document.getElementById('app').classList.contains('hidden'), err: !document.getElementById('lk-err').classList.contains('hidden')})");
    st = JSON.parse(st);
    R.check('lk-go без human-ввода → остался заблокированным', !st.app, JSON.stringify(st));

    /* ---------- (3b) после nudge → вход ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    ok = await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')");
    R.check('после nudge lk-go → вход выполнен', ok === true);

    /* ---------- (4) удаление профиля без ввода → подозрение → блокировка ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "document.getElementById('st-del-profile')");
    await sleep(3600); /* >3 с без human-ввода */
    await evalJs(cdp, "document.getElementById('st-del-profile').click()");
    await sleep(1500);
    st = await evalJs(cdp, "JSON.stringify({locked: document.getElementById('app').classList.contains('hidden'), screen: !document.getElementById('scr-lock').classList.contains('hidden')})");
    st = JSON.parse(st);
    R.check('st-del-profile без ввода >3 c → подозрение + блокировка', st.locked && st.screen, JSON.stringify(st));

    /* ---------- (4b) журнал содержит запись о подозрении ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    const log = await evalJs(cdp, "(App.store.get('actionLog')||[]).map(function(e){return e.text}).join('|')");
    R.check('в actionLog есть «подозрение на автоматику»', /подозрение на автоматику/i.test(log || ''), String(log).slice(0, 120));

    /* ---------- (5) файлы хранилища на месте, консоль чиста ---------- */
    const files = fs.readdirSync(path.join(dataDir, 'data', 'profiles'));
    R.check('vault.nce создан в изолированной папке', files.indexOf('vault.nce') >= 0, files.join(','));
    R.check('CONSOLE_ERRORS пуст', allErrs.length === 0, allErrs.join('; ').slice(0, 300));

    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }

  const pass = R.summary();
  process.exit(pass ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
