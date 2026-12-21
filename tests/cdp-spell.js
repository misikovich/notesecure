/* NoteClean tests — cdp-spell.js (порт 9355, запрос №13)
 * Орфография ENG + RU + молодёжный словарь, тумблер, сохранение настройки. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9355;
const PW = 'spell-pass-123';
const R = makeReporter('cdp-spell');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-spell-'));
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

    /* ---------- (1) словарь ---------- */
    const total = await evalJs(cdp, "NC_SPELL && Array.isArray(NC_SPELL.words) ? NC_SPELL.words.length : -1");
    R.check('словарь NC_SPELL загружен (≥300 слов)', total >= 300, String(total));
    const has = async (w) => evalJs(cdp, "NC_SPELL.words.indexOf(" + JSON.stringify(w) + ") >= 0");
    R.check('в словаре есть русские слова', await evalJs(cdp, "NC_SPELL.words.some(function(w){return /^[а-яё]+$/.test(w)})"));
    R.check('в словаре есть английские слова', await evalJs(cdp, "NC_SPELL.words.some(function(w){return /^[a-z]+$/.test(w)})"));
    R.check('RU молодёжное: краш', await has('краш'));
    R.check('RU молодёжное: вайб', await has('вайб'));
    R.check('RU молодёжное: рилс', await has('рилс'));
    R.check('RU молодёжное: скибиди', await has('скибиди'));
    R.check('EN молодёжное: skibidi', await has('skibidi'));
    R.check('EN молодёжное: delulu', await has('delulu'));
    R.check('EN молодёжное: lowkey', await has('lowkey'));

    /* ---------- (2) панель и галка ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(400);
    R.check('панель орфографии есть', await evalJs(cdp, "!!document.getElementById('st-spell-panel')"));
    R.check('галка включена по умолчанию', await evalJs(cdp, "document.getElementById('st-spell').checked === true"));
    R.check('spellcheck=true на <html>',
      (await evalJs(cdp, "document.documentElement.getAttribute('spellcheck')")) === 'true');
    R.check('#note-body эффективно spellcheck=true (inline-атрибут не перекрывает)',
      await evalJs(cdp, "document.getElementById('note-body').spellcheck === true && document.getElementById('note-body').getAttribute('spellcheck') !== 'false'"));
    R.check('#note-title эффективно spellcheck=true',
      await evalJs(cdp, "document.getElementById('note-title').spellcheck === true"));
    R.check('описание орфографии не обещает «не будет подчёркивать»',
      await evalJs(cdp, "!/не будет подчёркивать/.test(document.getElementById('st-spell-desc').textContent)"));

    /* мост подменяем, чтобы поймать вызов (на Windows он идёт в ncWin.spell) */
    await evalJs(cdp, "window.__spell=[]; NC.bridge.setSpellCheck=function(on,w){ window.__spell.push({on:!!on,n:(w||[]).length}); return true; }");

    /* ---------- (3) выключение ---------- */
    await evalJs(cdp, "var c=document.getElementById('st-spell'); c.checked=false; c.dispatchEvent(new Event('change'))");
    await sleep(500);
    R.check('выключение пишет spellOn=0', await evalJs(cdp, "App.store.get('spellOn',1) === 0"));
    R.check('spellcheck=false на <html>',
      (await evalJs(cdp, "document.documentElement.getAttribute('spellcheck')")) === 'false');
    R.check('#note-body эффективно spellcheck=false после выключения',
      await evalJs(cdp, "document.getElementById('note-body').spellcheck === false"));
    R.check('мост вызван с on=false', await evalJs(cdp, "window.__spell.length > 0 && window.__spell[window.__spell.length-1].on === false"),
      await evalJs(cdp, "JSON.stringify(window.__spell)"));
    R.check('подпись «Выключено»', /Выключено/.test(await evalJs(cdp, "document.getElementById('st-spell-note').textContent")));
    R.check('тост о выключении',
      await evalJs(cdp, "Array.from(document.querySelectorAll('#toasts .toast')).some(function(t){return /Орфография выключена/.test(t.textContent)})"));

    /* ---------- (4) переживает перерисовку и повторный вход ---------- */
    await evalJs(cdp, "App.navigate('notes'); App.navigate('settings')");
    await sleep(500);
    R.check('галка переживает перерисовку', await evalJs(cdp, "document.getElementById('st-spell').checked === false"));

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-lock').click()");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(3600);
    await evalJs(cdp, "document.getElementById('lk-pw').value='" + PW + "'");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(500);
    R.check('настройка переживает вход', await evalJs(cdp, "App.store.get('spellOn',1) === 0"));
    R.check('spellcheck остаётся false после входа',
      (await evalJs(cdp, "document.documentElement.getAttribute('spellcheck')")) === 'false');
    R.check('#note-body spellcheck=false остаётся после входа',
      await evalJs(cdp, "document.getElementById('note-body').spellcheck === false"));

    /* ---------- (5) включение обратно ---------- */
    await evalJs(cdp, "NC.bridge.setSpellCheck=function(on,w){ window.__spell.push({on:!!on,n:(w||[]).length}); return true; }");
    await evalJs(cdp, "App.navigate('settings')");
    await sleep(400);
    await evalJs(cdp, "var c=document.getElementById('st-spell'); c.checked=true; c.dispatchEvent(new Event('change'))");
    await sleep(500);
    R.check('включение пишет spellOn=1', await evalJs(cdp, "App.store.get('spellOn',1) === 1"));
    R.check('мост получает словарь (on=true, n≥300)',
      await evalJs(cdp, "window.__spell.length > 0 && window.__spell[window.__spell.length-1].on === true && window.__spell[window.__spell.length-1].n >= 300"),
      await evalJs(cdp, "JSON.stringify(window.__spell.slice(-1))"));
    R.check('подпись «Включено»', /Включено/.test(await evalJs(cdp, "document.getElementById('st-spell-note').textContent")));
    R.check('#note-body эффективно spellcheck=true после включения',
      await evalJs(cdp, "document.getElementById('note-body').spellcheck === true"));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
