/* NoteClean tests — cdp-nohide.js (порт 9347)
 * Кнопка «Скрыть профиль» удалена окончательно (Сессия 15):
 *  - нет элементов #st-hide-profile / #st-hidden-list;
 *  - нет App.hideProfile / App.unhideProfile;
 *  - текст панели «Профили» без слова «Скрыть»;
 *  - профиль с флагом hidden + файл vault.hid1.nce после перезагрузки
 *    возвращается в список, флаг hidden вычищается из реестра. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9347;
const PW = 'nohide-pass-123';
const R = makeReporter('cdp-nohide');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-nohide-'));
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

    /* ---------- элементы и API ---------- */
    R.check('#st-hide-profile удалён из DOM', await evalJs(cdp, "!document.getElementById('st-hide-profile')"));
    R.check('#st-hidden-list удалён из DOM', await evalJs(cdp, "!document.getElementById('st-hidden-list')"));
    R.check('App.hideProfile отсутствует', await evalJs(cdp, "typeof App.hideProfile === 'undefined'"));
    R.check('App.unhideProfile отсутствует', await evalJs(cdp, "typeof App.unhideProfile === 'undefined'"));

    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    const txt = await evalJs(cdp, "(document.querySelector('#view-settings .panel:nth-of-type(2)')||{innerText:''}).innerText || ''");
    const panelText = await evalJs(cdp, `(function(){
      var t = '';
      document.querySelectorAll('#view-settings .panel').forEach(function(p){
        if (/Профили/.test(p.innerText)) t = p.innerText;
      });
      return t;
    })()`);
    R.check('текст панели «Профили» без «Скрыть»', !!panelText && !/скрыт/i.test(panelText), (panelText || '').slice(0, 80));

    /* ---------- реестр с hidden-профилем ---------- */
    const seed = await evalJs(cdp, `Promise.all([
      NC.bridge.write('profiles.json', NC.util.utf8(JSON.stringify({ v: 1, active: 'default', profiles: [
        { id: 'default', name: 'Основное', created: 0 },
        { id: 'hid1', name: 'Скрытый', created: 0, hidden: true }
      ]}))),
      NC.bridge.write('vault.hid1.nce', new Uint8Array([1,2,3,4]))
    ]).then(function(){ return true; })`);
    R.check('реестр с hidden-профилем записан', seed === true);

    await cdp.send('Page.reload');
    await sleep(3500);
    await waitFor(cdp, "typeof App !== 'undefined' && App.profiles && App.profiles.length > 0", 20000);

    const profs = await evalJs(cdp, "JSON.stringify(App.profiles.map(function(p){return p.id}))");
    R.check('hidden-профиль вернулся в список', JSON.parse(profs).indexOf('hid1') >= 0, profs);

    const reg = await evalJs(cdp, "NC.bridge.read('profiles.json').then(function(b){ return b ? NC.util.fromUtf8(b) : ''; })");
    let regObj = null;
    try { regObj = JSON.parse(reg); } catch (e) { /* ignore */ }
    R.check('флаг hidden вычищен из реестра',
      !!regObj && regObj.profiles.every(function (p) { return !p.hidden; }),
      reg.slice(0, 120));
    R.check('App.profileId присутствует в списке',
      !!regObj && regObj.profiles.some(function (p) { return p.id === regObj.active; }),
      regObj ? regObj.active : 'n/a');

    /* на экране входа профиль выбирается из того же списка */
    const opt = await evalJs(cdp, "Array.from(document.getElementById('lk-profile').options).map(function(o){return o.value}).join(',')");
    R.check('в селекте входа есть скрытый ранее профиль', opt.indexOf('hid1') >= 0, opt);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
