/* NoteClean tests — cdp-import.js (порт 9368, вход по импорту vault.nce)
 *  (1) на экране создания есть кнопка «Войти по импорту» и скрытый input;
 *  (2) мусорный файл отклоняется с понятной ошибкой, хранилище не создаётся;
 *  (3) импорт vault.nce с паролем: файл восстановлен в текущем профиле,
 *      открывается экран входа, пароль от копии открывает заметку;
 *  (4) импорт в НОВЫЙ профиль: на экране входа кнопки импорта нет;
 *      «+ Новый» → экран создания → импорт копии без пароля (nopw)
 *      открывается сразу, старый профиль остаётся в списке.
 *  (5) экспорт профиля на Android — через saveExport в Download/NoteClean
 *      (blob-клик на WebView без DownloadListener теряется). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9368;
const PW = 'import-pass-123';
const R = makeReporter('cdp-import');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setImportFile(cdp, file) {
  const root = await cdp.send('DOM.getDocument', { depth: -1 });
  const n = await cdp.send('DOM.querySelector', { nodeId: root.root.nodeId, selector: '#start-import-file' });
  await cdp.send('DOM.setFileInputFiles', { files: [file], nodeId: n.nodeId });
  await sleep(400);
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-import-'));
  const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-import-bak-'));
  const backupPass = path.join(backupDir, 'backup-pass.nce');
  const backupNoPw = path.join(backupDir, 'backup-nopw.nce');
  const badFile = path.join(backupDir, 'not-a-vault.nce');
  fs.writeFileSync(badFile, 'это не файл хранилища NoteClean\n');
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    /* ---------- (1) создаём хранилище с паролем и заметкой ---------- */
    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')");
    const startUi = JSON.parse(await evalJs(cdp, `JSON.stringify({
      btn: !!document.getElementById('cr-import'),
      text: document.getElementById('cr-import') ? document.getElementById('cr-import').textContent.trim() : '',
      hint: document.getElementById('cr-import-hint') ? document.getElementById('cr-import-hint').textContent : '',
      input: !!document.getElementById('start-import-file')
    })`));
    R.check('экран создания: кнопка «Войти по импорту», подсказка про vault.nce и input файла',
      startUi.btn && /Войти по импорту/.test(startUi.text) && /vault\.nce/.test(startUi.hint) && startUi.input,
      JSON.stringify(startUi));

    await evalJs(cdp, "document.getElementById('cr-pw1').value=" + JSON.stringify(PW) + ";" +
                      "document.getElementById('cr-pw2').value=" + JSON.stringify(PW));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='Импортированная заметка';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(800);
    await evalJs(cdp, "App.save(true)");
    await sleep(400);
    const vaultPath = path.join(dataDir, 'data', 'profiles', 'vault.nce');
    R.check('экспортированная копия vault.nce существует', fs.existsSync(vaultPath) && fs.statSync(vaultPath).size > 100);
    fs.copyFileSync(vaultPath, backupPass);

    /* ---------- (2) «чистое устройство»: удаляем данные и перезагружаем ---------- */
    /* App.vault = null — иначе beforeunload в reload сохранит старый vault обратно */
    await evalJs(cdp, "App.vault = null; App.store = null; Promise.all([NC.bridge.remove('vault.nce'), NC.bridge.remove('local.nce'), NC.bridge.remove('profiles.json'), NC.bridge.remove('attempts.json')])");
    await cdp.send('Page.reload');
    await sleep(2500);
    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')", 20000);
    await sleep(400);
    R.check('после очистки данных показан экран создания (как на новом устройстве)',
      await evalJs(cdp, "!document.getElementById('scr-create').classList.contains('hidden') && App.vault === null"));

    /* мусорный файл отклоняется */
    await setImportFile(cdp, badFile);
    const bad = JSON.parse(await evalJs(cdp, `JSON.stringify({
      err: document.getElementById('cr-err').classList.contains('hidden') ? '' : document.getElementById('cr-err').textContent,
      screen: !document.getElementById('scr-create').classList.contains('hidden'),
      btnDis: document.getElementById('cr-import').disabled
    })`));
    R.check('не-хранилище отклонено с понятной ошибкой, экран создания остался',
      /Не удалось импортировать/.test(bad.err) && /Не файл хранилища/.test(bad.err) && bad.screen && !bad.btnDis, JSON.stringify(bad));

    /* ---------- (3) импорт копии с паролем с экрана создания ---------- */
    await setImportFile(cdp, backupPass);
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 15000);
    await sleep(300);
    const afterImp = JSON.parse(await evalJs(cdp, `JSON.stringify({
      lock: !document.getElementById('scr-lock').classList.contains('hidden'),
      pwRow: !document.getElementById('lk-pw-row').classList.contains('hidden'),
      go: document.getElementById('lk-go').textContent.trim(),
      vault: !!App.vault,
      toast: Array.prototype.map.call(document.querySelectorAll('#toasts .toast'), function(t){ return t.textContent; }).join('|')
    })`));
    R.check('импорт с паролем: открылся экран входа с полем пароля (без автовхода)',
      afterImp.lock && afterImp.pwRow && afterImp.go === 'Войти' && !afterImp.vault &&
      /импортировано/i.test(afterImp.toast), JSON.stringify(afterImp));

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";" +
                      "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(300);
    R.check('пароль от импортированной копии открывает хранилище, заметка на месте',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden') && " +
        "App.store.listNotes().some(function(n){ return n.title === 'Импортированная заметка'; })"));

    /* ---------- (4) импорт копии без пароля в НОВЫЙ профиль ---------- */
    const b64np = await evalJs(cdp, `(async function () {
      var v = await NC.vault.create('', null, NC.kdf.fallbackParams());
      v.header.nopw = 1;
      v.put({ id: 'np-import-1', t: 'note', title: 'Без пароля (импорт)', body: 'текст' }, 'devA');
      var b = await v.serialize();
      return NC.util.b64encode(b);
    })()`);
    fs.writeFileSync(backupNoPw, Buffer.from(String(b64np), 'base64'));

    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 20000);
    await sleep(300);
    const lockUi = JSON.parse(await evalJs(cdp, `JSON.stringify({
      importBtn: !!document.getElementById('lk-import'),
      shown: !document.getElementById('scr-lock').classList.contains('hidden')
    })`));
    R.check('экран входа: кнопки импорта нет (импорт — только для нового профиля)',
      !lockUi.importBtn && lockUi.shown, JSON.stringify(lockUi));

    /* «+ Новый» на экране входа → экран создания нового профиля → импорт */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-newprof').click()");
    await waitFor(cdp, "!!document.getElementById('np-name')", 8000);
    await evalJs(cdp, "document.getElementById('np-name').value='Импорт-профиль';" +
      "document.querySelector('#modals .modal .actions button.primary').click()");
    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden') && App.profileId !== 'default'", 15000);
    await sleep(400);
    const newProf = JSON.parse(await evalJs(cdp, `JSON.stringify({
      create: !document.getElementById('scr-create').classList.contains('hidden'),
      profiles: App.profiles.map(function (p) { return p.name; }),
      importBtn: !!document.getElementById('cr-import')
    })`));
    R.check('«+ Новый» создаёт профиль и открывает экран создания с кнопкой импорта; старый профиль на месте',
      newProf.create && newProf.profiles.length === 2 && newProf.profiles.indexOf('Импорт-профиль') >= 0 &&
      newProf.profiles.indexOf('Основное') >= 0 && newProf.importBtn, JSON.stringify(newProf));

    await setImportFile(cdp, backupNoPw);
    await waitFor(cdp, "App.store !== null && !document.getElementById('app').classList.contains('hidden')", 25000);
    await sleep(300);
    const npRes = JSON.parse(await evalJs(cdp, `JSON.stringify({
      open: !document.getElementById('app').classList.contains('hidden'),
      nopw: App.isPasswordless(),
      flag: !!(App.profiles.filter(function (p) { return p.id === App.profileId; })[0] || {}).nopw,
      note: App.store.listNotes().some(function (n) { return n.title === 'Без пароля (импорт)'; }),
      old: App.profiles.some(function (p) { return p.name === 'Основное'; })
    })`));
    R.check('копия без пароля импортирована в новый профиль и открыта сразу (nopw), старый профиль сохранён',
      npRes.open && npRes.nopw && npRes.flag && npRes.note && npRes.old, JSON.stringify(npRes));

    /* ---------- (5) экспорт профиля на Android → Download/NoteClean (saveExport), а не в blob ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await waitFor(cdp, "!document.getElementById('view-settings').classList.contains('hidden')");
    await sleep(400);
    await evalJs(cdp, `(function () {
      window.__saveCalls = [];
      window.ncAndroid = { saveExport: function (name, b64) { window.__saveCalls.push({ name: name, len: (b64 || '').length }); return true; } };
      NC.bridge.platform = 'android';
      return true;
    })()`);
    await evalJs(cdp, "document.getElementById('st-export').click()");
    await waitFor(cdp, "window.__saveCalls && window.__saveCalls.length > 0", 15000);
    await sleep(300);
    const expRes = JSON.parse(await evalJs(cdp, `JSON.stringify({
      calls: window.__saveCalls,
      msg: document.getElementById('st-backup-msg').textContent,
      btn: document.getElementById('st-export') ? document.getElementById('st-export').textContent.trim() : ''
    })`));
    R.check('экспорт профиля на Android идёт через saveExport в Download/NoteClean (а не в blob-клик, который на WebView теряется)',
      expRes.calls.length === 1 && /^NoteClean-backup-.*\.nce$/.test(expRes.calls[0].name) && expRes.calls[0].len > 100 &&
      /Download\/NoteClean/.test(expRes.msg) && /Файлы/.test(expRes.msg), JSON.stringify(expRes));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(300);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(backupDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
