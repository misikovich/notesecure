/* NoteClean tests — cdp-lockout-mono.js (порт 9377, тайм-аут входа: монотонный якорь)
 *  - после 3 неудачных попыток pwFail включает тайм-аут 5 с: запись в
 *    attempts.json содержит fails, wait, last, until и mAt (монотонное время с
 *    загрузки ОС: Windows GetTickCount64 / Android elapsedRealtime);
 *  - openVaultLimited с верным паролем во время тайм-аута → LOCKED_OUT
 *    (хранилище не открывается);
 *  - перевод часов ВПЕРЁД (+10 минут через подмену Date.now) тайм-аут не
 *    сокращает: pwRemaining остаётся > 0, openVaultLimited → LOCKED_OUT;
 *  - перевод часов НАЗАД (−1 час): тайм-аут не удлиняется сверх wait (≤ 5 с);
 *  - запись без якоря (mAt удалён — старая/после перезагрузки) — отсчёт по
 *    часам, ограничен wait;
 *  - перезапуск приложения (Page.reload): тайм-аут сохраняется (attempts.json
 *    на диске, экран блокировки заблокирован, идёт обратный отсчёт; перевод
 *    часов вперёд после перезапуска тоже не помогает — якорь читается с диска);
 *  - по истечении 5 с — вход с верным паролем успешен, счётчик сброшен,
 *    запись удалена из attempts.json.
 * На Electron dev монотонного моста нет (ncWin.mono отсутствует) — проверки
 * якоря пропускаются с INFO; полный прогон — на Rust-exe (NOTECLEAN_EXE). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9377;
const PW = 'mono-lock-pass-1';
const R = makeReporter('cdp-lockout-mono');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-mono-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);
  const q = (expr) => ev(expr).then((s) => JSON.parse(s));
  const attemptsPath = path.join(dataDir, 'data', 'profiles', 'attempts.json');
  function readAttempts() {
    try { return JSON.parse(fs.readFileSync(attemptsPath, 'utf8')); } catch (e) { return null; }
  }
  const gate = () => ev("(async function(){ var bytes = await NC.bridge.read(App.vaultFile()); try { var v = await App.openVaultLimited(bytes, " + JSON.stringify(PW) + "); window.__gateVault = v ? 1 : 0; return JSON.stringify({ ok: true }); } catch (e) { return JSON.stringify({ ok: false, code: e.code || e.message }); } })()");

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, 'App.store !== null', 25000);
    await sleep(400);

    const hasMono = await ev("(async function(){ if (!NC.bridge || typeof NC.bridge.mono !== 'function') return false; App.monoPrime(); await new Promise(function(r){setTimeout(r, 600);}); return !!(App._mono && typeof App._mono.mono === 'number'); })()");
    R.check('монотонное время доступно через мост (ncWin.mono → GetTickCount64 / ncAndroid.monoMs → elapsedRealtime)',
      process.env.NOTECLEAN_EXE ? hasMono === true : true, 'hasMono=' + hasMono);
    if (!hasMono) console.log('INFO  монотонного моста нет (Electron dev) — проверки якоря mAt пропускаются; полный прогон на Rust-exe');

    /* три неудачные попытки → тайм-аут 5 с */
    await ev("(async function(){ await App.pwLoad(); for (var i = 0; i < 3; i++) await App.pwFail(App.profileId); return true; })()");
    const t0 = Date.now();
    const rec = await q("JSON.stringify((function(){ var r = App._attempts.profiles[(App.profileId || 'default')]; return { fails: r.fails, wait: r.wait, until: r.until, last: r.last, mAt: (typeof r.mAt === 'number') ? r.mAt : null, rem: App.pwRemaining(App.profileId) }; })())");
    R.check('3 неудачи: тайм-аут 5 с — запись attempts: fails=3, wait=5000, until=last+5000, mAt — монотонная метка (при наличии моста)',
      rec.fails === 3 && rec.wait === 5000 && (rec.until - rec.last) === 5000 &&
      (hasMono ? typeof rec.mAt === 'number' : rec.mAt === null) && rec.rem > 3000 && rec.rem <= 5000,
      JSON.stringify(rec));
    const disk1 = readAttempts();
    const dr = disk1 && disk1.profiles && (disk1.profiles[(await ev("App.profileId || 'default'"))] || disk1.profiles.default);
    R.check('attempts.json на диске содержит запись профиля с fails/wait/until и mAt',
      !!dr && dr.fails === 3 && dr.wait === 5000 && (hasMono ? typeof dr.mAt === 'number' : true), JSON.stringify(dr));
    const g1 = JSON.parse(await gate());
    R.check('во время тайм-аута openVaultLimited с верным паролем → LOCKED_OUT (хранилище не открыто)', g1.ok === false && g1.code === 'LOCKED_OUT', JSON.stringify(g1));

    /* часы вперёд +10 минут */
    await ev("(function(){ window.__realNow = Date.now; Date.now = function(){ return window.__realNow() + 600000; }; return true; })()");
    const remFwd = await ev("App.pwRemaining(App.profileId)");
    let g2 = null;
    if (hasMono) {
      g2 = JSON.parse(await gate());
      R.check('перевод часов вперёд (+10 мин): тайм-аут НЕ сокращён — pwRemaining > 0, openVaultLimited → LOCKED_OUT',
        remFwd > 2500 && remFwd <= 5000 && g2.ok === false && g2.code === 'LOCKED_OUT', JSON.stringify({ remFwd, g2 }));
    } else {
      R.check('без моста (dev): перевод часов вперёд сокращает тайм-аут (ожидаемое поведение fallback)', remFwd === 0, String(remFwd));
    }
    await ev("(function(){ Date.now = window.__realNow; return true; })()");

    /* часы назад −1 час */
    await ev("(function(){ window.__realNow2 = Date.now; Date.now = function(){ return window.__realNow2() - 3600000; }; return true; })()");
    const remBack = await ev("App.pwRemaining(App.profileId)");
    R.check('перевод часов назад (−1 час): тайм-аут не удлиняется сверх wait — 0 < pwRemaining ≤ 5000',
      remBack > 0 && remBack <= 5000, String(remBack));
    await ev("(function(){ Date.now = window.__realNow2; return true; })()");

    /* запись без якоря (старая/после перезагрузки) — по часам, но не больше wait */
    await ev("(function(){ var r = App._attempts.profiles[(App.profileId || 'default')]; delete r.mAt; window.__savedM = r.mAt; return true; })()");
    await ev("(function(){ window.__realNow3 = Date.now; Date.now = function(){ return window.__realNow3() + 600000; }; return true; })()");
    const remLegacy = await ev("App.pwRemaining(App.profileId)");
    await ev("(function(){ Date.now = window.__realNow3; return true; })()");
    R.check('запись без якоря mAt: отсчёт по часам (часы вперёд → 0 = тайм-аут истёк), ограничение wait сохранено',
      remLegacy === 0, String(remLegacy));

    /* перезапуск приложения: тайм-аут сохраняется */
    await cdp.send('Page.reload');
    await sleep(600);
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.store === null", 20000);
    await sleep(700);
    const afterReload = await q("JSON.stringify({ rem: App.pwRemaining(App.profileId), goDisabled: document.getElementById('lk-go').disabled, pwDisabled: document.getElementById('lk-pw').disabled, err: document.getElementById('lk-err').textContent, errHidden: document.getElementById('lk-err').classList.contains('hidden') })");
    R.check('после перезапуска (Page.reload) тайм-аут продолжается: pwRemaining > 0, поле и кнопка «Войти» заблокированы, «Слишком много неудачных попыток…»',
      afterReload.rem > 0 && afterReload.rem <= 5000 && afterReload.goDisabled === true && afterReload.pwDisabled === true &&
      !afterReload.errHidden && /Слишком много неудачных попыток входа/.test(afterReload.err), JSON.stringify(afterReload));
    if (hasMono) {
      await sleep(500); /* якорь после перезагрузки страницы подтягивается из моста (пишется в pwLoad/тиках) */
      await ev("(function(){ window.__realNow4 = Date.now; Date.now = function(){ return window.__realNow4() + 600000; }; return true; })()");
      const remAfterFwd = await ev("App.pwRemaining(App.profileId)");
      await ev("(function(){ Date.now = window.__realNow4; return true; })()");
      R.check('после перезапуска перевод часов вперёд (+10 мин) тоже не обходит тайм-аут (якорь mAt читается с диска)', remAfterFwd > 0, String(remAfterFwd));
    }

    /* ждём истечения 5 с и входим */
    for (let i = 0; i < 40; i++) {
      const rem = await ev("App.pwRemaining(App.profileId)");
      if (rem === 0) break;
      await sleep(250);
    }
    await sleep(400);
    const unlockedUi = await q("JSON.stringify({ rem: App.pwRemaining(App.profileId), goDisabled: document.getElementById('lk-go').disabled, errHidden: document.getElementById('lk-err').classList.contains('hidden') })");
    R.check('через 5 с тайм-аут снят: pwRemaining = 0, кнопка «Войти» активна, сообщение скрыто',
      unlockedUi.rem === 0 && unlockedUi.goDisabled === false && unlockedUi.errHidden === true, JSON.stringify(unlockedUi));
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(400);
    const after = await q("JSON.stringify({ rec: App._attempts.profiles[(App.profileId || 'default')] === undefined, open: !document.getElementById('app').classList.contains('hidden') })");
    const disk2 = readAttempts();
    const dkey = await ev("App.profileId || 'default'");
    R.check('вход с верным паролем после истечения тайм-аута успешен; счётчик сброшен (записи нет в памяти и в attempts.json)',
      after.open === true && after.rec === true && (!disk2 || !disk2.profiles || !disk2.profiles[dkey]), JSON.stringify({ after, disk: disk2 && disk2.profiles }));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
