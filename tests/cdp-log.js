/* NoteClean tests — cdp-log.js (порт 9353, запросы №5 и №15)
 * Журнал действий: тумблер, записи, предупреждения об автоматике красным,
 * БЕЗ лимита истории (250 записей), очистка, выключение/включение. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9353;
const PW = 'log-pass-123';
const R = makeReporter('cdp-log');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-log-'));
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

    /* ---------- (1) панель и тумблер ---------- */
    R.check('панель журнала и тумблер есть',
      await evalJs(cdp, "!!document.getElementById('st-log-on') && !!document.getElementById('st-log-list')"));
    R.check('тумблер включён по умолчанию', await evalJs(cdp, "document.getElementById('st-log-on').checked === true"));
    R.check('запись о создании хранилища уже есть',
      await evalJs(cdp, "/Хранилище создано/.test((App.store.get('actionLog')||[]).map(function(e){return e.text}).join('|'))"));

    /* ---------- (2) предупреждение об автоматике — красное ---------- */
    await evalJs(cdp, "App.logAction('Предупреждение: подозрение на автоматику (тест)', 1)");
    await sleep(400);
    R.check('warn-запись помечена флагом', await evalJs(cdp, "(App.store.get('actionLog')||[]).slice(-1)[0].warn === 1"));
    R.check('warn-запись имеет класс log-warn в списке',
      await evalJs(cdp, "!!document.querySelector('#st-log-list .log-row.log-warn')"));
    const color = await evalJs(cdp, `(function(){
      var el = document.querySelector('#st-log-list .log-warn .log-warn-text');
      return el ? getComputedStyle(el).color : '';
    })()`);
    R.check('warn-текст красный', color === 'rgb(255, 153, 161)', color);

    /* ---------- (3) журнал без лимита: 250 записей ---------- */
    await evalJs(cdp, "App.navigate('notes')");
    await sleep(300);
    const n = await evalJs(cdp, `(function(){
      for (var i = 0; i < 250; i++) App.logAction('массовая запись ' + i);
      return App.store.get('actionLog', []).length;
    })()`);
    R.check('250 записей сохраняются (лимит 200 снят)', n >= 250, String(n));

    await evalJs(cdp, "App.navigate('settings')");
    await sleep(600);
    const cnt = await evalJs(cdp, "document.getElementById('st-log-count').textContent");
    R.check('счётчик «Записей: N» без «/200»', /^Записей: \d+$/.test(cnt) && cnt.indexOf('/200') < 0, cnt);
    R.check('в списке отрисованы все записи (≥250 строк)',
      (await evalJs(cdp, "document.querySelectorAll('#st-log-list .log-row').length")) >= 250,
      await evalJs(cdp, "String(document.querySelectorAll('#st-log-list .log-row').length)"));

    /* ---------- (4) выключение тумблера ---------- */
    await evalJs(cdp, "var c=document.getElementById('st-log-on'); c.checked=false; c.dispatchEvent(new Event('change'))");
    await sleep(500);
    R.check('выключение пишется в настройки', await evalJs(cdp, "App.store.get('actionLogOn', 1) === 0"));
    const before = await evalJs(cdp, "(App.store.get('actionLog')||[]).length");
    const added = await evalJs(cdp, "App.logAction('не должно попасть в журнал')");
    const after = await evalJs(cdp, "(App.store.get('actionLog')||[]).length");
    R.check('при выключенном журнале записи не добавляются', added === false && after === before, before + '→' + after);

    /* ---------- (5) включение ---------- */
    await evalJs(cdp, "var c=document.getElementById('st-log-on'); c.checked=true; c.dispatchEvent(new Event('change'))");
    await sleep(400);
    R.check('включение возобновляет запись',
      (await evalJs(cdp, "App.logAction('после включения')")) === true &&
      await evalJs(cdp, "App.store.get('actionLogOn', 1) === 1"));

    /* ---------- (6) очистка ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('st-log-clear').click()");
    await waitFor(cdp, "document.querySelector('.modal-back') !== null");
    await nudge(cdp);
    await evalJs(cdp, `(function(){
      var b = Array.from(document.querySelectorAll('.modal-back .actions button')).filter(function(x){return /^Да$/.test(x.textContent.trim())})[0];
      if (b) b.click();
    })()`);
    await sleep(700);
    R.check('очистка стирает журнал', await evalJs(cdp, "(App.store.get('actionLog')||[]).length === 0"));
    R.check('счётчик после очистки пуст',
      (await evalJs(cdp, "document.getElementById('st-log-count').textContent")).trim() === '');
    R.check('строк в списке нет', await evalJs(cdp, "document.querySelectorAll('#st-log-list .log-row').length === 0"));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
