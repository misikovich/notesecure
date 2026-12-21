/* NoteClean tests — cdp-lockout.js (порт 9367, тайм-аут после неудачных попыток входа)
 * Проверяет защиту от перебора пароля с экрана блокировки:
 *  (1) первые 3 ошибки — без паузы, показывают остаток попыток;
 *  (2) 3-я ошибка включает тайм-аут 5 с: поле и кнопка «Войти» заблокированы,
 *      счётчик сохраняется в data/profiles/attempts.json;
 *  (3) во время тайм-аута вход не выполняется даже с верным паролем;
 *  (4) тайм-аут переживает перезагрузку страницы (attempts.json);
 *  (5) после окончания паузы ввод снова доступен; 4-я ошибка → пауза 10 с;
 *  (6) верный пароль сбрасывает счётчик; вход выполняется;
 *  (7) иконки кнопок резервной копии: «Экспорт» — стрелка вверх (upload),
 *      «Импорт» — стрелка вниз (download). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9367;
const PW = 'lockout-pass-123';
const WRONG = 'wrong-pass-000';
const R = makeReporter('cdp-lockout');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const attemptsFile = (dataDir) => path.join(dataDir, 'data', 'profiles', 'attempts.json');
const readAttempts = (dataDir) => {
  try { return JSON.parse(fs.readFileSync(attemptsFile(dataDir), 'utf8')); } catch (e) { return null; }
};

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-lockout-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");

    /* ---------- (0) проверка сложности пароля на экране создания ---------- */
    const weakTry = async (pw) => {
      await evalJs(cdp, "document.getElementById('cr-pw1').value=" + JSON.stringify(pw) + ";" +
        "document.getElementById('cr-pw1').dispatchEvent(new Event('input',{bubbles:true}));" +
        "document.getElementById('cr-pw2').value=" + JSON.stringify(pw));
      await nudge(cdp);
      await evalJs(cdp, "document.getElementById('cr-go').click()");
      await sleep(250);
      return JSON.parse(await evalJs(cdp, `JSON.stringify({
        err: document.getElementById('cr-err').classList.contains('hidden') ? '' : document.getElementById('cr-err').textContent,
        hint: document.getElementById('cr-pw-strength').textContent,
        vault: !!App.vault
      })`));
    };
    let w = await weakTry('11111111');
    R.check('создание: пароль из 8 одинаковых цифр отклонён',
      /повторяющ/i.test(w.err) && /Очень слабый/.test(w.hint) && !w.vault, JSON.stringify(w));
    w = await weakTry('12345678');
    R.check('создание: последовательность 12345678 отклонена',
      /последовательность/i.test(w.err) && !w.vault, JSON.stringify(w));
    w = await weakTry('password');
    R.check('создание: популярный пароль отклонён', /распространённых/.test(w.err) && !w.vault, JSON.stringify(w));
    await evalJs(cdp, "document.getElementById('cr-pw1').value=" + JSON.stringify(PW) + ";" +
      "document.getElementById('cr-pw1').dispatchEvent(new Event('input',{bubbles:true}));" +
      "document.getElementById('cr-pw2').value=" + JSON.stringify(PW));
    const hintStrong = await evalJs(cdp, "document.getElementById('cr-pw-strength').textContent");
    R.check('создание: индикатор сильного пароля', /Отличный пароль/.test(hintStrong), hintStrong);

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);

    /* блокируем и проверяем стартовое состояние */
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')");
    await sleep(400);

    const state = () => evalJs(cdp, `JSON.stringify({
      err: document.getElementById('lk-err').classList.contains('hidden') ? '' : document.getElementById('lk-err').textContent,
      goDis: document.getElementById('lk-go').disabled,
      pwDis: document.getElementById('lk-pw').disabled,
      rem: App.pwRemaining(),
      left: App.pwAttemptsLeft(),
      vault: !!App.vault
    })`).then(JSON.parse);

    /* попытка ввода: клик по «Войти» и ожидание окончания проверки */
    async function tryPw(pw) {
      await nudge(cdp);
      await evalJs(cdp, "document.getElementById('lk-pw').value=" + JSON.stringify(pw) + ";" +
                        "document.getElementById('lk-go').click()");
      await sleep(120);
      await waitFor(cdp, "App._lkBusy === false || document.getElementById('app') && !document.getElementById('app').classList.contains('hidden')", 30000);
      await sleep(120);
      return state();
    }

    let st = await state();
    R.check('до ошибок: 3 попытки, тайм-аута нет', st.left === 3 && st.rem === 0 && !st.goDis && !st.pwDis, JSON.stringify(st));

    /* ---------- (1) первые две ошибки — без паузы ---------- */
    st = await tryPw(WRONG);
    R.check('1-я ошибка: «Неверный пароль… Осталось попыток: 2», без паузы',
      /Неверный пароль/.test(st.err) && /Осталось попыток: 2/.test(st.err) && st.rem === 0 && !st.goDis && !st.pwDis && !st.vault, JSON.stringify(st));
    st = await tryPw(WRONG);
    R.check('2-я ошибка: «Осталось попыток: 1», без паузы',
      /Неверный пароль/.test(st.err) && /Осталось попыток: 1/.test(st.err) && st.rem === 0 && !st.goDis && !st.pwDis, JSON.stringify(st));

    /* ---------- (2) 3-я ошибка → тайм-аут 5 с ---------- */
    const t3 = Date.now();
    st = await tryPw(WRONG);
    R.check('3-я ошибка: тайм-аут ~5 с, поле и кнопка заблокированы',
      /Слишком много неудачных попыток/.test(st.err) && /Повторите через/.test(st.err) &&
      st.rem > 1500 && st.rem <= 5000 && st.goDis && st.pwDis && st.left === 0, JSON.stringify(st));

    const file1 = readAttempts(dataDir);
    const rec1 = file1 && file1.profiles && file1.profiles.default;
    R.check('attempts.json: fails=3, until в будущем',
      !!rec1 && rec1.fails === 3 && rec1.until > Date.now() && fs.existsSync(attemptsFile(dataDir)),
      rec1 ? JSON.stringify(rec1) : 'нет файла/записи');

    /* ---------- (3) во время тайм-аута вход не выполняется ---------- */
    const early = await evalJs(cdp, "App.unlockWithPassword(" + JSON.stringify(PW) + ", false)");
    st = await state();
    R.check('во время тайм-аута даже верный пароль не открывает хранилище',
      early === false && st.vault === false && st.goDis === true, 'early=' + early + ' ' + JSON.stringify(st));

    /* ---------- (4) тайм-аут переживает перезагрузку страницы ---------- */
    await cdp.send('Page.reload');
    await sleep(2800);
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden')", 20000);
    await sleep(600);
    st = await state();
    R.check('после перезагрузки тайм-аут сохранился (attempts.json прочитан)',
      st.rem > 0 && st.goDis && st.pwDis && /Слишком много неудачных попыток/.test(st.err), JSON.stringify(st));

    /* ---------- (5) пауза истекает → ввод снова доступен ---------- */
    await waitFor(cdp, "App.pwRemaining() === 0 && !document.getElementById('lk-go').disabled && !document.getElementById('lk-pw').disabled", 9000);
    await sleep(400);
    st = await state();
    R.check('после окончания паузы поле и кнопка разблокированы, ошибка скрыта',
      st.rem === 0 && !st.goDis && !st.pwDis && st.err === '', JSON.stringify(st));
    R.check('пауза 3-й ошибки — около 5 с', Date.now() - t3 >= 4500 && Date.now() - t3 < 20000, 'прошло ' + (Date.now() - t3) + ' мс');

    /* ---------- (6) 4-я ошибка → пауза 10 с; верный пароль сбрасывает счётчик ---------- */
    st = await tryPw(WRONG);
    R.check('4-я ошибка: пауза ~10 с (экспоненциально), поле и кнопка заблокированы',
      /Слишком много неудачных попыток/.test(st.err) && st.rem > 6000 && st.rem <= 10000 && st.goDis && st.pwDis, JSON.stringify(st));
    const file2 = readAttempts(dataDir);
    R.check('attempts.json: fails=4', !!(file2 && file2.profiles && file2.profiles.default && file2.profiles.default.fails === 4),
      file2 ? JSON.stringify(file2.profiles && file2.profiles.default) : 'нет файла');

    /* ускоряем пробу: сдвигаем until в памяти (сам тайм-аут 10 с уже проверен выше);
     * с 1.2.15 остаток считается и по монотонному якорю (wait/mAt) — гасим и его */
    await evalJs(cdp, "(function(){ var r = App._attempts.profiles.default; r.last = Date.now() - 60000; r.until = Date.now() - 1; r.wait = 0; delete r.mAt; return true; })()");
    await waitFor(cdp, "!document.getElementById('lk-go').disabled && !document.getElementById('lk-pw').disabled", 3000);
    await tryPw(PW);
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(300);
    const after = JSON.parse(await evalJs(cdp, `JSON.stringify({
      open: !document.getElementById('app').classList.contains('hidden'),
      left: App.pwAttemptsLeft(), rem: App.pwRemaining(),
      entry: !!(App._attempts.profiles && App._attempts.profiles.default)
    })`));
    const file3 = readAttempts(dataDir);
    R.check('верный пароль открыл хранилище и сбросил счётчик',
      after.open && after.left === 3 && after.rem === 0 && !after.entry &&
      !(file3 && file3.profiles && file3.profiles.default), JSON.stringify(after) + ' file=' + JSON.stringify(file3));

    const cooldowns = JSON.parse(await evalJs(cdp, "JSON.stringify([0,1,2,3,4,5,6,7,8,9,20].map(function(n){return App.pwCooldownMs(n)}))"));
    R.check('шкала пауз: 0,0,0,5с,10с,20с,40с,80с,160с,300с,300с (потолок 5 мин)',
      JSON.stringify(cooldowns) === JSON.stringify([0, 0, 0, 5000, 10000, 20000, 40000, 80000, 160000, 300000, 300000]),
      JSON.stringify(cooldowns));

    /* ---------- (7) иконки кнопок резервной копии ---------- */
    const icons = JSON.parse(await evalJs(cdp, `JSON.stringify({
      exp: document.querySelector('#st-export use').getAttribute('href'),
      imp: document.querySelector('#st-import use').getAttribute('href'),
      uploadIsUp: /M12 15V4/.test(document.getElementById('ico-upload').innerHTML),
      downloadIsDown: /M12 4v11/.test(document.getElementById('ico-download').innerHTML)
    })`));
    R.check('иконки резервной копии: «Экспорт» — стрелка вверх, «Импорт» — стрелка вниз',
      icons.exp === '#ico-upload' && icons.imp === '#ico-download' && icons.uploadIsUp && icons.downloadIsDown, JSON.stringify(icons));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
