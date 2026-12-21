/* NoteClean tests — cdp-split.js (порт 9356, запрос №3)
 * Разделы «Заметки/Паутина/Цепочки» меняют ширину:
 *  - ручки .splitter между колонками, min/max-упоры, двойной клик — сброс;
 *  - ширина пишется в профиль (splitSizes) и переживает повторный вход;
 *  - на ≤900px ручки скрыты, инлайн-ширины сняты. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9356;
const PW = 'split-pass-123';
const R = makeReporter('cdp-split');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function drag(cdp, sel, dx) {
  const box = await evalJs(cdp, `(function(){var r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2})})()`);
  const p = JSON.parse(box);
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: p.x, y: p.y, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + Math.round(dx * i / 6), y: p.y, button: 'left', buttons: 1 });
    await sleep(60);
  }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: p.x + dx, y: p.y, button: 'left', clickCount: 1 });
  await sleep(400);
}

const widthOf = (cdp, sel) => evalJs(cdp, `Math.round(document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect().width)`);

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-split-'));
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

    /* ---------- (1) ручки есть и видимы ---------- */
    const keys = await evalJs(cdp, "Array.from(document.querySelectorAll('.splitter')).map(function(s){return s.getAttribute('data-split')}).sort().join(',')");
    R.check('5 ручек с ожидаемыми data-split (добавлена sheets-list — раздел «Таблицы»)',
      keys === 'chains-list,graph-inspector,notes-folders,notes-list,sheets-list', keys);

    const vis = await evalJs(cdp, `Array.from(document.querySelectorAll('.splitter')).filter(function(s){return getComputedStyle(s).display !== 'none'}).length`);
    R.check('на десктопе ручки видимы (≥3)', vis >= 3, String(vis));

    /* ---------- (2) перетаскивание меняет ширину ---------- */
    const w0 = await widthOf(cdp, '.notes-folders');
    await drag(cdp, '.splitter[data-split="notes-folders"]', 60);
    const w1 = await widthOf(cdp, '.notes-folders');
    R.check('перетаскивание вправо расширяет колонку папок на ~60px', Math.abs((w1 - w0) - 60) <= 8, w0 + '→' + w1);

    const sizes = await evalJs(cdp, "JSON.stringify(App.store.get('splitSizes', null))");
    let sz = null; try { sz = JSON.parse(sizes); } catch (e) { /* ignore */ }
    R.check('ширина записана в splitSizes', !!sz && sz['notes-folders'] === w1, sizes);

    /* ---------- (3) упоры min/max ---------- */
    await drag(cdp, '.splitter[data-split="notes-folders"]', 2000);
    const wMax = await widthOf(cdp, '.notes-folders');
    R.check('упор max = 380px', wMax === 380, String(wMax));
    await drag(cdp, '.splitter[data-split="notes-folders"]', -2000);
    const wMin = await widthOf(cdp, '.notes-folders');
    R.check('упор min = 140px', wMin === 140, String(wMin));

    /* ---------- (4) размер переживает повторный вход ---------- */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(600);
    const wAfter = await widthOf(cdp, '.notes-folders');
    R.check('ширина применилась после повторного входа', wAfter === 140, String(wAfter));

    /* ---------- (5) двойной клик — сброс ---------- */
    const box = JSON.parse(await evalJs(cdp, `(function(){var r=document.querySelector('.splitter[data-split="notes-folders"]').getBoundingClientRect();return JSON.stringify({x:r.left+r.width/2,y:r.top+r.height/2})})()`));
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 2 });
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x, y: box.y, button: 'left', clickCount: 2 });
    await sleep(500);
    R.check('двойной клик снимает inline-ширину',
      (await evalJs(cdp, "document.querySelector('.notes-folders').style.width")) === '');
    const sz2 = await evalJs(cdp, "JSON.stringify(App.store.get('splitSizes', null))");
    let szObj = null; try { szObj = JSON.parse(sz2); } catch (e) { /* ignore */ }
    R.check('ключ удалён из splitSizes', !szObj || szObj['notes-folders'] === undefined, sz2);

    /* ---------- (6) ≤900px: ручки скрыты, ширины сняты ---------- */
    await drag(cdp, '.splitter[data-split="notes-list"]', 40);
    const hasInline = await evalJs(cdp, "document.querySelector('.notes-list').style.width !== ''");
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 780, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(700);
    const disp = await evalJs(cdp, "getComputedStyle(document.querySelector('.splitter')).display");
    R.check('на 780px ручки скрыты', disp === 'none', disp);
    R.check('инлайн-ширины сняты на узком экране',
      (await evalJs(cdp, "document.querySelector('.notes-list').style.width")) === '', 'было инлайн=' + hasInline);
    await cdp.send('Emulation.clearDeviceMetricsOverride');
    await sleep(400);

    /* ---------- (7) ручка инспектора паутины прячется вместе с ним ---------- */
    await evalJs(cdp, "App.navigate('graph')");
    await sleep(500);
    const spVis = await evalJs(cdp, `(function(){
      var s = document.querySelector('.splitter[data-split="graph-inspector"]');
      return getComputedStyle(s).display !== 'none';
    })()`);
    const inspHidden = await evalJs(cdp, "document.getElementById('g-inspector').classList.contains('hidden')");
    R.check('ручка инспектора скрыта, когда инспектор закрыт', inspHidden ? spVis === false : true,
      'inspHidden=' + inspHidden + ' splitterVisible=' + spVis);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
