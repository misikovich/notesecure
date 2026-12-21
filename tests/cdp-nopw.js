/* NoteClean tests — cdp-nopw.js (порт 9366, профиль без пароля, 1.2.9)
 * Проверяем осознанный режим «без пароля»: пароль не задаётся и не хранится
 * (пустой пароль, только маркер nopw в заголовке/реестре), автозапуск, кнопка
 * «Войти без пароля», настройки, DOCX без пароля, установка пароля.
 * В конце — совместимость со старым профилем, где в profiles.json лежал
 * случайный ключ auto (np1-…): он по-прежнему открывается автоматически.
 * Плюс проверка маскировки пароля (type=password, только точки, без «глаза»). */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9366;
const NEWPASS = 'new-pass-123456';
const LEGACY_KEY = 'np1-LEGACY-TEST-KEY-0123456789abcdef';
const R = makeReporter('cdp-nopw');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* аудит маскировки пароля: типы полей и CSS-правила «только точки» */
const MASK_AUDIT = `(function () {
  var pws = Array.prototype.slice.call(document.querySelectorAll('input[type="password"]'));
  var discRule = false, revealRule = false, clearRule = false;
  for (var s = 0; s < document.styleSheets.length; s++) {
    var rs; try { rs = document.styleSheets[s].cssRules; } catch (e) { continue; }
    for (var i = 0; i < rs.length; i++) {
      var r = rs[i], sel = r.selectorText || '', st = r.style;
      if (!st) continue;
      if (/input\\[type="password"\\]/.test(sel) && /disc/.test(st.getPropertyValue('-webkit-text-security') || '')) discRule = true;
      if (/::-ms-reveal/.test(sel) && st.getPropertyValue('display') === 'none') revealRule = true;
      if (/::-ms-clear/.test(sel) && st.getPropertyValue('display') === 'none') clearRule = true;
    }
  }
  var p1 = document.getElementById('cr-pw1');
  return {
    count: pws.length,
    ids: pws.map(function (x) { return x.id || '(no-id)'; }),
    allTypePassword: pws.every(function (x) { return x.type === 'password'; }),
    discRule: discRule, revealRule: revealRule, clearRule: clearRule,
    textSecurity: p1 ? (getComputedStyle(p1).webkitTextSecurity || getComputedStyle(p1).getPropertyValue('-webkit-text-security') || '') : '',
    toggles: document.querySelectorAll('button.pw-toggle, [data-pw-toggle], .pw-reveal, .toggle-password, [data-show-password]').length
  };
})()`;
async function maskAudit(cdp) {
  return JSON.parse(await evalJs(cdp, 'JSON.stringify(' + MASK_AUDIT + ')'));
}

async function readHeader(cdp) {
  return JSON.parse(await evalJs(cdp, `NC.bridge.read(App.vaultFile()).then(function (b) {
    if (!b) return '{"none":true}';
    var nl = b.indexOf(10);
    return JSON.stringify(JSON.parse(NC.util.fromUtf8(b.subarray(0, nl))));
  })`));
}

async function readProfiles(cdp) {
  return await evalJs(cdp, `NC.bridge.read('profiles.json').then(function (b) {
    return b ? NC.util.fromUtf8(b) : '';
  })`);
}

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-nopw-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  try {
    await sleep(2500);
    const { cdp } = await connect(PORT);
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')", 20000);

    /* ---------- (1) создание без пароля ---------- */
    R.check('на экране создания есть галочка «Без пароля»',
      await evalJs(cdp, "!!document.getElementById('cr-nopw')"));
    const mask0 = await maskAudit(cdp);
    R.check('маска пароля: поля пароля — type=password, CSS прячет «глаз»/очистку и рисует точки',
      mask0.count >= 2 && mask0.ids.indexOf('cr-pw1') >= 0 && mask0.ids.indexOf('cr-pw2') >= 0 &&
      mask0.allTypePassword && mask0.discRule && mask0.revealRule && mask0.clearRule && mask0.toggles === 0,
      JSON.stringify(mask0));
    await evalJs(cdp, `(function(){
      var c = document.getElementById('cr-nopw');
      c.checked = true;
      c.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    })()`);
    const hiddenPw = await evalJs(cdp, `['cr-pw1-row','cr-pw2-row','cr-kf-use-row'].every(function(id){
      return document.getElementById(id).classList.contains('hidden');
    })`);
    const hintTxt = await evalJs(cdp, "document.getElementById('cr-nopw-hint').textContent");
    R.check('пароль и файл-ключ скрыты, предупреждение честное (пароль не хранится, доступ к data/)',
      hiddenPw && await evalJs(cdp, "!document.getElementById('cr-nopw-hint').classList.contains('hidden')") &&
      /не задаётся и не хранится/.test(hintTxt) && /data\//.test(hintTxt), hintTxt);

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 30000);
    R.check('профиль создан и открыт без ввода пароля',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')"));

    const pstate = JSON.parse(await evalJs(cdp, `JSON.stringify({
      quick: App.quickPassword(), auto: App.autoKey(), pl: App.isPasswordless()
    })`));
    R.check('новый профиль без пароля: пароль пустой, случайного ключа auto нет',
      pstate.quick === '' && pstate.auto === '' && pstate.pl === true, JSON.stringify(pstate));

    const reg = await readProfiles(cdp);
    const regJson = JSON.parse(reg);
    const activeP = regJson.profiles.filter((p) => p.id === regJson.active)[0];
    R.check('profiles.json: только флаг nopw, без auto и np1-',
      activeP && activeP.nopw === 1 && !('auto' in activeP) &&
      reg.indexOf('"auto"') < 0 && reg.indexOf('np1-') < 0,
      'active=' + JSON.stringify(activeP));

    const header = await readHeader(cdp);
    const openEmpty = await evalJs(cdp, `NC.bridge.read(App.vaultFile()).then(function (b) {
      return NC.vault.open(b, '', null).then(function (v) {
        var ok = !!v.header.nopw;
        NC.util.zero(v.dek);
        return ok;
      });
    })`);
    R.check('vault.nce: маркер nopw в заголовке, хранилище открывается пустым паролем',
      header.nopw === 1 && openEmpty === true, JSON.stringify(header));

    /* заметка для экспорта DOCX и проверки сохранности */
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "!!document.querySelector('.note-card')");
    await evalJs(cdp, "document.getElementById('note-title').value='Без пароля — заметка';" +
      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}));" +
      "document.getElementById('note-body').value='текст для DOCX';" +
      "document.getElementById('note-body').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(900);
    await evalJs(cdp, "App.save(true)");

    /* ---------- (2) ручная блокировка: кнопка «Войти без пароля» ---------- */
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 20000);
    const lockUi = JSON.parse(await evalJs(cdp, `JSON.stringify({
      nopw: !document.getElementById('lk-nopw').classList.contains('hidden'),
      go: document.getElementById('lk-go').classList.contains('hidden'),
      pw: document.getElementById('lk-pw-row').classList.contains('hidden'),
      bio: document.getElementById('lk-bio').classList.contains('hidden'),
      hint: document.getElementById('lk-hint').textContent
    })`));
    R.check('экран блокировки: «Войти без пароля», поля пароля/биометрии скрыты, подсказка честная',
      lockUi.nopw && lockUi.go && lockUi.pw && lockUi.bio &&
      /пароль не задан и не требуется/.test(lockUi.hint) && /данные\//.test(lockUi.hint),
      JSON.stringify(lockUi));

    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-nopw').click()");
    await waitFor(cdp, "App.vault !== null", 30000);
    R.check('кнопка «Войти без пароля» открывает профиль',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')"));

    /* ---------- (3) после перезапуска профиль открывается сам ---------- */
    await cdp.send('Page.reload');
    await sleep(2500);
    await waitFor(cdp,
      "document.getElementById('app') && !document.getElementById('app').classList.contains('hidden') && !!App.vault",
      30000);
    R.check('после перезапуска вход автоматический (без экрана пароля)',
      await evalJs(cdp, "document.getElementById('scr-lock').classList.contains('hidden') && App.quickPassword() === ''"));
    R.check('заметка сохранилась и доступна в профиле без пароля',
      await evalJs(cdp, "App.store.listNotes().some(function(n){return n.title === 'Без пароля — заметка'})"));

    /* ---------- (4) настройки: статус, маска, DOCX без пароля ---------- */
    await evalJs(cdp, "App.navigate('settings')");
    await sleep(400);
    const sec = JSON.parse(await evalJs(cdp, `JSON.stringify({
      txt: document.getElementById('st-kf-state').textContent,
      backup: document.getElementById('st-backup-note').textContent,
      row: document.getElementById('st-old-pw-row').classList.contains('hidden'),
      btn: document.getElementById('st-apply-sec').textContent
    })`));
    R.check('настройки: статус «профиль без пароля... не хранится», кнопка «Установить пароль»',
      /профиль без пароля/.test(sec.txt) && /не хранится/.test(sec.txt) && /data\//.test(sec.txt) &&
      sec.row && /Установить пароль/.test(sec.btn), JSON.stringify(sec));
    R.check('настройки: подсказка резервной копии честная (открывается без пароля)',
      /без пароля/.test(sec.backup), sec.backup);

    const mask1 = await maskAudit(cdp);
    const maskIdsOk = ['cr-pw1', 'cr-pw2', 'lk-pw', 'st-old-pw', 'st-new-pw', 'st-new-pw2']
      .every((id) => mask1.ids.indexOf(id) >= 0);
    R.check('маска пароля в настройках: все поля type=password, без кнопок показа',
      maskIdsOk && mask1.allTypePassword && mask1.discRule && mask1.revealRule &&
      mask1.clearRule && mask1.toggles === 0, JSON.stringify(mask1));

    /* DOCX в профиле без пароля: без запроса пароля, обычный (незашифрованный) DOCX */
    await evalJs(cdp, "document.getElementById('ex-docx').click()");
    await sleep(300);
    R.check('DOCX без пароля: модалка пароля не открывается',
      await evalJs(cdp, "!document.getElementById('ex-docx-pw')"));
    await waitFor(cdp, "/Экспортировано \\(DOCX/.test(document.getElementById('ex-msg').textContent)", 30000);
    const expDir = path.join(dataDir, 'data', 'exports');
    let docxBytes = null, docxFile = null;
    for (let i = 0; i < 40 && !docxBytes; i++) {
      if (fs.existsSync(expDir)) {
        const list = fs.readdirSync(expDir).filter((n) => /\.docx$/i.test(n));
        if (list.length) { docxFile = list[0]; docxBytes = fs.readFileSync(path.join(expDir, docxFile)); }
      }
      if (!docxBytes) await sleep(250);
    }
    const docxMagic = docxBytes ? docxBytes.subarray(0, 4).toString('hex') : '';
    const encPkgHex = Buffer.from('EncryptedPackage', 'utf16le').toString('hex');
    R.check('DOCX профиля без пароля сохранён как обычный ZIP без шифрования',
      !!docxBytes && docxMagic === '504b0304' && docxBytes.toString('hex').indexOf(encPkgHex) < 0,
      'file=' + docxFile + ' magic=' + docxMagic + ' size=' + (docxBytes && docxBytes.length));
    R.check('журнал: экспорт DOCX без пароля',
      await evalJs(cdp, "(App.store.get('actionLog')||[]).some(function(e){return /DOCX без пароля/.test(e.text)})"));

    /* ---------- (5) установка пароля ---------- */
    await evalJs(cdp, `(function(){
      document.getElementById('st-new-pw').value = ${JSON.stringify(NEWPASS)};
      document.getElementById('st-new-pw2').value = ${JSON.stringify(NEWPASS)};
      return true;
    })()`);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('st-apply-sec').click()");
    await waitFor(cdp, "!!document.querySelector('#modals .modal')", 10000);
    await nudge(cdp);
    await evalJs(cdp, "(function(){var b=document.querySelector('#modals .modal .actions button.primary'); if(b) b.click(); return !!b;})()");
    await waitFor(cdp, "!App.isPasswordless()", 40000);
    R.check('пароль установлен — режим «без пароля» выключен',
      await evalJs(cdp, "!App.isPasswordless() && App.quickPassword() === null"));
    const reg2 = await readProfiles(cdp);
    const active2 = JSON.parse(reg2).profiles[0];
    R.check('реестр: флаг nopw и auto удалены',
      reg2.indexOf('"nopw"') < 0 && reg2.indexOf('"auto"') < 0 && reg2.indexOf('np1-') < 0,
      JSON.stringify(active2));
    const header2 = await readHeader(cdp);
    R.check('заголовок vault.nce после установки пароля без маркера nopw',
      !('nopw' in header2), JSON.stringify(header2));

    /* ---------- (6) обычный вход по новому паролю ---------- */
    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 20000);
    const lockNormal = JSON.parse(await evalJs(cdp, `JSON.stringify({
      nopwHidden: document.getElementById('lk-nopw').classList.contains('hidden'),
      pwShown: !document.getElementById('lk-pw-row').classList.contains('hidden'),
      pwType: document.getElementById('lk-pw').type,
      hint: document.getElementById('lk-hint').textContent
    })`));
    R.check('обычный экран блокировки: поле пароля с маскировкой, кнопки «без пароля» нет',
      lockNormal.nopwHidden && lockNormal.pwShown && lockNormal.pwType === 'password' &&
      /Хранилище зашифровано/.test(lockNormal.hint), JSON.stringify(lockNormal));
    await evalJs(cdp, "document.getElementById('lk-pw').value=" + JSON.stringify(NEWPASS));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.vault !== null && App.store !== null", 30000);
    R.check('после установки пароля вход по паролю работает, заметка на месте',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden') && App.store.listNotes().some(function(n){return n.title === 'Без пароля — заметка'})"));

    /* ---------- (7) совместимость со старым профилем auto (np1-…) ---------- */
    await evalJs(cdp, `(function () {
      var legacy = ${JSON.stringify(LEGACY_KEY)};
      var pw = ${JSON.stringify(NEWPASS)};
      /* перешифровываем заголовок «под старый auto-ключ»; App.vault.header
       * тоже обновляем, иначе beforeunload при reload перезапишет файл
       * старым (парольным) заголовком */
      return NC.crypto.rewrap(App.vault.header, App.vault.dek, pw, null, legacy, null, NC.kdf.fallbackParams()).then(function (nh) {
        App.vault.header = nh;
        return App.vault.serialize();
      }).then(function (out) {
        return NC.bridge.write(App.vaultFile(), out);
      }).then(function () {
        var p = App.profiles.filter(function (x) { return x.id === App.profileId; })[0];
        delete p.nopw;
        p.auto = legacy;
        return NC.bridge.write('profiles.json', NC.util.utf8(JSON.stringify({ v: 1, active: App.profileId, profiles: App.profiles })));
      }).then(function () { return true; });
    })()`);
    await cdp.send('Page.reload');
    await sleep(2500);
    await waitFor(cdp, "!!App.vault && !!App.store && !document.getElementById('app').classList.contains('hidden')", 30000);
    R.check('старый профиль с ключом auto (np1-…) открывается автоматически',
      await evalJs(cdp, "document.getElementById('scr-lock').classList.contains('hidden') && App.autoKey() === " + JSON.stringify(LEGACY_KEY) + " && App.quickPassword() === " + JSON.stringify(LEGACY_KEY)),
      await evalJs(cdp, "JSON.stringify({auto: App.autoKey(), quick: App.quickPassword()})"));
    R.check('данные старого auto-профиля на месте',
      await evalJs(cdp, "App.store.listNotes().some(function(n){return n.title === 'Без пароля — заметка'})"));

    await evalJs(cdp, "App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 20000);
    const lockLegacy = JSON.parse(await evalJs(cdp, `JSON.stringify({
      nopw: !document.getElementById('lk-nopw').classList.contains('hidden'),
      hint: document.getElementById('lk-hint').textContent
    })`));
    R.check('старый auto-профиль на блокировке: «Войти без пароля» и честная подсказка про ключ рядом',
      lockLegacy.nopw && /ключ хранится рядом/.test(lockLegacy.hint), JSON.stringify(lockLegacy));
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('lk-nopw').click()");
    await waitFor(cdp, "App.vault !== null", 30000);
    R.check('старый auto-профиль открывается кнопкой «Войти без пароля»',
      await evalJs(cdp, "!document.getElementById('app').classList.contains('hidden')"));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 400));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e && e.stack || e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
