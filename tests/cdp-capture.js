/* NoteClean tests — cdp-capture.js (порт 9352, запрос №10)
 * Тумблер «Скриншоты и запись экрана»:
 *  - на десктопе панели нет; при платформе android — видна, по умолчанию выкл.;
 *  - включение → мост setCapture(true), allowCapture=1, подпись «Разрешено»;
 *  - переживает перерисовку и повторный вход; выключение → false/0. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9352;
const PW = 'capture-pass-123';
const R = makeReporter('cdp-capture');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-capture-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    await evalJs(cdp, "document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(400);

    /* ---------- (1) на десктопе панели нет ---------- */
    const hiddenWin = await evalJs(cdp, "document.getElementById('st-capture-panel').classList.contains('hidden')");
    R.check('на винде панель скриншотов скрыта', hiddenWin === true);

    /* ---------- (2) имитация android ---------- */
    await evalJs(cdp, "NC.bridge.platform='android'; window.__cap=[]; " +
      "NC.bridge.setCapture=function(on){ window.__cap.push(on); return true; }; " +
      "App.navigate('notes'); App.navigate('settings')");
    await sleep(600);
    R.check('при android панель видна', await evalJs(cdp, "!document.getElementById('st-capture-panel').classList.contains('hidden')"));
    R.check('по умолчанию скриншоты запрещены',
      await evalJs(cdp, "document.getElementById('st-capture').checked === false && App.store.get('allowCapture',0) === 0"));
    R.check('подпись «Запрещено»', /Запрещено/.test(await evalJs(cdp, "document.getElementById('st-capture-note').textContent")));

    /* ---------- (3) включение ---------- */
    await evalJs(cdp, "var c=document.getElementById('st-capture'); c.checked=true; c.dispatchEvent(new Event('change'))");
    await sleep(500);
    R.check('включение зовёт мост setCapture(true)', await evalJs(cdp, "JSON.stringify(window.__cap) === '[true]'"),
      await evalJs(cdp, "JSON.stringify(window.__cap)"));
    R.check('настройка allowCapture=1 сохранена', await evalJs(cdp, "App.store.get('allowCapture',0) === 1"));
    R.check('подпись «Разрешено»', /Разрешено/.test(await evalJs(cdp, "document.getElementById('st-capture-note').textContent")));
    R.check('тост о разрешении показан',
      await evalJs(cdp, "Array.from(document.querySelectorAll('#toasts .toast')).some(function(t){return /Скриншоты разрешены/.test(t.textContent)})"));

    /* ---------- (4) переживает перерисовку ---------- */
    await evalJs(cdp, "App.navigate('notes'); App.navigate('settings')");
    await sleep(600);
    R.check('галка переживает перерисовку', await evalJs(cdp, "document.getElementById('st-capture').checked === true"));

    /* ---------- (5) переживает блокировку/вход ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await evalJs(cdp, "NC.bridge.platform='android'; App.navigate('settings')");
    await sleep(700);
    R.check('после повторного входа галка включена', await evalJs(cdp, "document.getElementById('st-capture').checked === true"));

    /* ---------- (6) выключение ---------- */
    await evalJs(cdp, "var c=document.getElementById('st-capture'); c.checked=false; c.dispatchEvent(new Event('change'))");
    await sleep(500);
    R.check('выключение зовёт мост false', await evalJs(cdp, "window.__cap[window.__cap.length-1] === false"),
      await evalJs(cdp, "JSON.stringify(window.__cap)"));
    R.check('настройка allowCapture=0', await evalJs(cdp, "App.store.get('allowCapture',0) === 0"));

    /* ---------- (7) возврат на win ---------- */
    await evalJs(cdp, "NC.bridge.platform='win'; App.navigate('notes'); App.navigate('settings')");
    await sleep(500);
    R.check('при win панель снова скрыта', await evalJs(cdp, "document.getElementById('st-capture-panel').classList.contains('hidden')"));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
