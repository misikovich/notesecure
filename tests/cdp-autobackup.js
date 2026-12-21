/* NoteClean tests — cdp-autobackup.js (порт 9375, автоматический резервный экспорт)
 *  - свежий профиль: autoBackup=1 (вкл. по умолчанию), autoBackupFreq='month';
 *  - первый вход → data/exports/NoteClean-auto-ГГГГ-ММ-ДД.nce (валидный
 *    заголовок NoteCleanVault, kdf/wrap), тост «Автобэкап: копия vault.nce
 *    сохранена», момент автобэкапа — мс в localStorage nc.autoBackupLast.<профиль>;
 *  - Настройки → «Резервная копия»: чекбокс «Автоматический резервный экспорт»
 *    включён; список «Частота автобэкапа» (Каждый день / Раз в неделю /
 *    Раз в месяц), по умолчанию «Раз в месяц»; пояснение «Включено: …»;
 *    «Последний автобэкап: ГГГГ-ММ-ДД ЧЧ:ММ»;
 *  - в пределах периода повторный вход копию не создаёт;
 *  - «прошёл месяц» (last = now − 31 день) → вход создаёт свежую копию;
 *  - частота «Раз в неделю»: last = now − 2 дня → вход НЕ создаёт копию (2 < 7);
 *  - смена частоты на «Каждый день» сразу запускает автобэкап (2 дня ≥ 1),
 *    тост «Частота автобэкапа изменена»; autoBackupFreq='day';
 *  - выключение: autoBackup=0, тост «Автобэкап выключен», пояснение
 *    «Выключено: …»; вход даже через 31 день копию НЕ создаёт; настройка
 *    переживает блокировку;
 *  - включение обратно сразу запускает автобэкап (прошло ≥ периода);
 *  - EN: подписи/опции/тосты переведены, дата автобэкапа не переводится;
 *  - CONSOLE_ERRORS пуст. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9375;
const PW = 'autobackup-pass-1';
const R = makeReporter('cdp-autobackup');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DAY = 86400000;
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function stampNow(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-autobackup-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);
  const q = (expr) => ev(expr).then((s) => JSON.parse(s));
  const expDir = path.join(dataDir, 'data', 'exports');
  const stamp = stampNow();
  const autoFile = path.join(expDir, 'NoteClean-auto-' + stamp + '.nce');
  const autoRe = /^NoteClean-auto-\d{4}-\d{2}-\d{2}\.nce$/;
  function autoFiles() { try { return fs.readdirSync(expDir).filter((n) => autoRe.test(n)); } catch (e) { return []; } }
  function mt(p) { try { return fs.statSync(p).mtimeMs; } catch (e) { return 0; } }
  async function waitFile(p, pred, timeoutMs) {
    const t0 = Date.now();
    while (Date.now() - t0 < (timeoutMs || 9000)) {
      if (fs.existsSync(p) && (!pred || pred())) return true;
      await sleep(150);
    }
    return false;
  }
  async function unlock() {
    await ev('App.lock(false)');
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 25000);
    await sleep(300);
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(350);
  }
  const lastVal = () => ev("localStorage.getItem('nc.autoBackupLast.' + (App.profileId || 'default'))");
  async function setLast(ms) { await ev("localStorage.setItem('nc.autoBackupLast.' + (App.profileId || 'default'), " + JSON.stringify(String(ms)) + ")"); }

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, 'App.store !== null', 25000);
    await sleep(300);
    const defaults = await q("JSON.stringify({on:App.store.get('autoBackup', 1), freq:App.store.get('autoBackupFreq', 'month')})");
    R.check('свежий профиль: autoBackup по умолчанию 1 (включён), частота по умолчанию «month»', defaults.on === 1 && defaults.freq === 'month', JSON.stringify(defaults));

    /* ================= (1) первый вход → автобэкап ================= */
    const ok1 = await waitFile(autoFile, null, 10000);
    const bytes1 = ok1 ? fs.readFileSync(autoFile) : Buffer.alloc(0);
    const head1 = bytes1.slice(0, 200).toString('utf8');
    R.check('первый вход: создан data/exports/NoteClean-auto-' + stamp + '.nce (валидный заголовок NoteCleanVault, kdf/wrap)',
      ok1 && bytes1.length > 200 && head1.indexOf('{"fmt":"NoteCleanVault"') === 0 && head1.indexOf('"kdf"') > 0 && head1.indexOf('"wrap"') > 0,
      JSON.stringify({ ok1, len: bytes1.length, head: head1.slice(0, 80) }));
    await sleep(200);
    const t1 = await ev("document.getElementById('toasts').innerText");
    R.check('тост «Автобэкап: копия vault.nce сохранена»', /Автобэкап: копия vault\.nce сохранена/.test(t1), t1);
    const lv1 = Number(await lastVal());
    R.check('момент автобэкапа сохранён локально в мс (nc.autoBackupLast.<профиль> ≈ сейчас)',
      isFinite(lv1) && Math.abs(Date.now() - lv1) < 60000 && autoFiles().length === 1, JSON.stringify({ lv1, files: autoFiles() }));

    /* ================= (2) настройки ================= */
    await ev("App.navigate('settings')"); await sleep(400);
    const ui1 = await q(`JSON.stringify({
      has: !!document.getElementById('st-auto-backup'),
      checked: document.getElementById('st-auto-backup').checked,
      label: document.getElementById('st-auto-backup').closest('label').textContent.trim(),
      note: document.getElementById('st-auto-backup-note').textContent,
      when: document.getElementById('st-auto-backup-when').textContent,
      whenNotr: document.getElementById('st-auto-backup-when').hasAttribute('data-nc-notr'),
      freqSel: !!document.getElementById('st-auto-backup-freq'),
      freq: document.getElementById('st-auto-backup-freq') ? document.getElementById('st-auto-backup-freq').value : '',
      opts: Array.prototype.map.call(document.querySelectorAll('#st-auto-backup-freq option'), function (o) { return o.value + ':' + o.textContent; }),
      freqLabel: document.getElementById('st-auto-backup-freq') ? document.getElementById('st-auto-backup-freq').closest('label').childNodes[0].textContent.trim() : '',
      panel: document.getElementById('st-export').closest('.panel').innerText
    })`);
    R.check('Настройки → «Резервная копия»: чекбокс «Автоматический резервный экспорт» включён, пояснение «Включено: …», дата «Последний автобэкап: ГГГГ-ММ-ДД ЧЧ:ММ»',
      ui1.has && ui1.checked === true && ui1.label === 'Автоматический резервный экспорт' &&
      ui1.note === 'Включено: автобэкап сохраняет копию vault.nce при входе с выбранной частотой (в data/exports на Windows, Download/NoteClean на Android).' &&
      /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(ui1.when) && ui1.when.indexOf(stamp) === 0 && ui1.whenNotr && /Последний автобэкап:/.test(ui1.panel), JSON.stringify(ui1));
    R.check('«Частота автобэкапа»: список day/week/month (Каждый день / Раз в неделю / Раз в месяц), выбрано «month»',
      ui1.freqSel && ui1.freq === 'month' && ui1.freqLabel === 'Частота автобэкапа' &&
      JSON.stringify(ui1.opts) === JSON.stringify(['day:Каждый день', 'week:Раз в неделю', 'month:Раз в месяц']), JSON.stringify({ f: ui1.freq, o: ui1.opts }));

    /* ================= (3) в пределах месяца — не экспортирует ================= */
    const mtA = mt(autoFile);
    await unlock();
    await sleep(2600);
    R.check('повторный вход в пределах месяца: копия не пересоздаётся (mtime не изменился), файл один',
      mt(autoFile) === mtA && autoFiles().length === 1, JSON.stringify({ mtA, now: mt(autoFile), files: autoFiles() }));

    /* ================= (4) прошёл месяц (31 день) → новая копия ================= */
    await setLast(Date.now() - 31 * DAY);
    await sleep(1100);
    await unlock();
    const ok2 = await waitFile(autoFile, () => mt(autoFile) > mtA, 9000);
    const lv2 = Number(await lastVal());
    R.check('прошло 31 дня (частота «month»): вход создаёт свежую копию (mtime обновлён), момент автобэкапа обновлён',
      ok2 && mt(autoFile) > mtA && Math.abs(Date.now() - lv2) < 60000, JSON.stringify({ mtA, now: mt(autoFile), lv2 }));

    /* ================= (5) частота «Раз в неделю»: 2 дня — рано ================= */
    await ev("App.navigate('settings')"); await sleep(350);
    await ev("(function(){var s=document.getElementById('st-auto-backup-freq'); s.value='week'; s.dispatchEvent(new Event('change')); return true;})()");
    await sleep(500);
    const wk = await q("JSON.stringify({freq:App.store.get('autoBackupFreq', ''), sel:document.getElementById('st-auto-backup-freq').value, toast:document.getElementById('toasts').innerText})");
    R.check('смена частоты на «week»: autoBackupFreq=week, тост «Частота автобэкапа изменена»; сразу после свежего автобэкапа копия не создаётся',
      wk.freq === 'week' && wk.sel === 'week' && /Частота автобэкапа изменена/.test(wk.toast), JSON.stringify(wk));
    await sleep(1100);
    await setLast(Date.now() - 2 * DAY);
    const mtW = mt(autoFile);
    await unlock();
    await sleep(2600);
    R.check('частота «week», прошло 2 дня: вход копию НЕ создаёт (2 < 7 дней)',
      mt(autoFile) === mtW && Math.abs(Date.now() - Number(await lastVal()) - 2 * DAY) < 60000, JSON.stringify({ mtW, now: mt(autoFile) }));

    /* ================= (6) частота «Каждый день» при last=2 дня → сразу автобэкап ================= */
    await ev("App.navigate('settings')"); await sleep(350);
    await ev("(function(){var s=document.getElementById('st-auto-backup-freq'); s.value='day'; s.dispatchEvent(new Event('change')); return true;})()");
    const ok3 = await waitFile(autoFile, () => mt(autoFile) > mtW, 9000);
    await sleep(300);
    const dy = await q("JSON.stringify({freq:App.store.get('autoBackupFreq', ''), sel:document.getElementById('st-auto-backup-freq').value, toast:document.getElementById('toasts').innerText, last:localStorage.getItem('nc.autoBackupLast.' + (App.profileId || 'default'))})");
    R.check('смена частоты на «day» при last=2 дня: autoBackupFreq=day, немедленно выполнен автобэкап (mtime обновлён, last≈сейчас), тост «Частота автобэкапа изменена»',
      ok3 && dy.freq === 'day' && dy.sel === 'day' && Math.abs(Date.now() - Number(dy.last)) < 60000 &&
      /Частота автобэкапа изменена/.test(dy.toast), JSON.stringify({ ok3, freq: dy.freq, last: dy.last, toast: dy.toast.slice(-120) }));
    const mtD = mt(autoFile);
    await setLast(Date.now() - 2 * DAY);
    await unlock();
    await sleep(200);
    const ok3b = await waitFile(autoFile, () => mt(autoFile) > mtD, 9000);
    R.check('частота «day», прошло 2 дня: обычный вход тоже создаёт копию', ok3b && mt(autoFile) > mtD, JSON.stringify({ mtD, now: mt(autoFile) }));

    /* ================= (7) выключение ================= */
    await ev("App.navigate('settings')"); await sleep(350);
    await ev("(function(){var cb=document.getElementById('st-auto-backup'); cb.checked=false; cb.dispatchEvent(new Event('change')); return true;})()");
    await sleep(400);
    const off = await q("JSON.stringify({val:App.store.get('autoBackup', 1), note:document.getElementById('st-auto-backup-note').textContent, toast:document.getElementById('toasts').innerText})");
    R.check('выключение: autoBackup=0, пояснение «Выключено: …», тост «Автобэкап выключен»',
      off.val === 0 && off.note === 'Выключено: автоматический резервный экспорт не выполняется.' && /Автобэкап выключен/.test(off.toast), JSON.stringify(off));
    await ev("App.save(true)"); await sleep(400);
    await setLast(Date.now() - 31 * DAY);
    const mtOff = mt(autoFile);
    await sleep(1100);
    await unlock();
    await sleep(3000);
    R.check('выключенный автобэкап: даже через 31 день вход копию НЕ создаёт; настройка пережила блокировку (autoBackup=0)',
      mt(autoFile) === mtOff && Number(await lastVal()) < Date.now() - 30 * DAY && (await ev("App.store.get('autoBackup', 1)")) === 0,
      JSON.stringify({ mtOff, now: mt(autoFile), val: await ev("App.store.get('autoBackup', 1)") }));

    /* ================= (8) включение обратно → сразу автобэкап ================= */
    await ev("App.navigate('settings')"); await sleep(350);
    await ev("(function(){var cb=document.getElementById('st-auto-backup'); cb.checked=true; cb.dispatchEvent(new Event('change')); return true;})()");
    const ok4 = await waitFile(autoFile, () => mt(autoFile) > mtOff, 9000);
    await sleep(300);
    const on = await q("JSON.stringify({val:App.store.get('autoBackup', 1), last:Number(localStorage.getItem('nc.autoBackupLast.' + (App.profileId || 'default'))), when:document.getElementById('st-auto-backup-when').textContent, note:document.getElementById('st-auto-backup-note').textContent, toast:document.getElementById('toasts').innerText})");
    R.check('включение обратно: autoBackup=1, сразу выполнен автобэкап (mtime обновлён, last≈сейчас), тост «Автобэкап включён»',
      ok4 && on.val === 1 && Math.abs(Date.now() - on.last) < 60000 && on.when.indexOf(stamp) === 0 &&
      on.note.indexOf('Включено: автобэкап сохраняет копию vault.nce') === 0 && /Автобэкап включён/.test(on.toast), JSON.stringify(on));

    /* ================= (9) EN / RU ================= */
    await sleep(4000);
    await ev("NC.i18n.apply('en')"); await sleep(400);
    const en1 = await q(`JSON.stringify({
      label: document.getElementById('st-auto-backup').closest('label').textContent.trim(),
      note: document.getElementById('st-auto-backup-note').textContent,
      when: document.getElementById('st-auto-backup-when').textContent,
      freqLabel: document.getElementById('st-auto-backup-freq').closest('label').childNodes[0].textContent.trim(),
      opts: Array.prototype.map.call(document.querySelectorAll('#st-auto-backup-freq option'), function (o) { return o.textContent; }),
      panel: document.getElementById('st-export').closest('.panel').innerText
    })`);
    R.check('EN: «Automatic backup export», «Enabled: the auto backup saves a copy of vault.nce on sign-in with the selected frequency…», дата не переведена',
      en1.label === 'Automatic backup export' &&
      en1.note === 'Enabled: the auto backup saves a copy of vault.nce on sign-in with the selected frequency (to data/exports on Windows, Download/NoteClean on Android).' &&
      en1.when.indexOf(stamp) === 0 && /Last auto backup:/.test(en1.panel), JSON.stringify(en1).slice(0, 400));
    R.check('EN: «Auto backup frequency» — Every day / Once a week / Once a month',
      en1.freqLabel === 'Auto backup frequency' && JSON.stringify(en1.opts) === JSON.stringify(['Every day', 'Once a week', 'Once a month']), JSON.stringify({ l: en1.freqLabel, o: en1.opts }));
    await ev("(function(){var s=document.getElementById('st-auto-backup-freq'); s.value='week'; s.dispatchEvent(new Event('change')); return true;})()");
    await sleep(350);
    const en2 = await q("JSON.stringify({toast:document.getElementById('toasts').innerText, freq:App.store.get('autoBackupFreq', '')})");
    R.check('EN: смена частоты — тост «Auto backup frequency changed», autoBackupFreq=week', /Auto backup frequency changed/.test(en2.toast) && en2.freq === 'week', JSON.stringify(en2));
    await ev("(function(){var cb=document.getElementById('st-auto-backup'); cb.checked=false; cb.dispatchEvent(new Event('change')); return true;})()");
    await sleep(350);
    const en3 = await q("JSON.stringify({note:document.getElementById('st-auto-backup-note').textContent, toast:document.getElementById('toasts').innerText})");
    R.check('EN: выключение — тост «Auto backup disabled», пояснение Disabled…',
      /Auto backup disabled/.test(en3.toast) && en3.note === 'Disabled: automatic backup export does not run.', JSON.stringify(en3));
    await ev("NC.i18n.apply('ru')"); await sleep(300);
    const ru1 = await q("JSON.stringify({label:document.getElementById('st-auto-backup').closest('label').textContent.trim(), freqLabel:document.getElementById('st-auto-backup-freq').closest('label').childNodes[0].textContent.trim(), opts:Array.prototype.map.call(document.querySelectorAll('#st-auto-backup-freq option'), function (o) { return o.textContent; })})");
    R.check('RU обратно: «Автоматический резервный экспорт», «Частота автобэкапа», опции снова по-русски',
      ru1.label === 'Автоматический резервный экспорт' && ru1.freqLabel === 'Частота автобэкапа' &&
      JSON.stringify(ru1.opts) === JSON.stringify(['Каждый день', 'Раз в неделю', 'Раз в месяц']), JSON.stringify(ru1));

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
