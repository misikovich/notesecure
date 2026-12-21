/* NoteClean tests — cdp-share.js (порт 9362, запросы №19 и №20)
 * №19: передача профиля по Bluetooth (кадры 3/4) и приём на стартовом окне.
 * №20: ожидание подключения ограничено таймаутом и показывает ошибку. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9362;
const PW = 'share-pass-123';
const R = makeReporter('cdp-share');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-share-'));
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

    /* заметка, которая уедет в переданном профиле */
    await evalJs(cdp, "document.getElementById('btn-new-note').click()");
    await waitFor(cdp, "document.querySelector('.note-card') !== null");
    await evalJs(cdp, "document.getElementById('note-title').value='Для нового устройства';" +
                      "document.getElementById('note-title').dispatchEvent(new Event('input',{bubbles:true}))");
    await sleep(900);

    /* ---------- (1) кнопки и отсутствие симулятора ---------- */
    await evalJs(cdp, "App.navigate('sync')");
    await waitFor(cdp, "!document.getElementById('view-sync').classList.contains('hidden')");
    await sleep(400);
    R.check('кнопка «Передать профиль» есть', await evalJs(cdp, "!!document.getElementById('sync-send')"));
    R.check('симулятор удалён из релиза', await evalJs(cdp, "!document.getElementById('sim-go') && !document.getElementById('sim-log')"));
    R.check('кнопка входа по синхронизации на стартовом окне', await evalJs(cdp, "!!document.getElementById('cr-sync')"));
    R.check('кнопка «Показать все Bluetooth-устройства» есть',
      await evalJs(cdp, "!!document.getElementById('sync-all') && !document.getElementById('sync-all').classList.contains('hidden')"));

    /* ---------- (2) отправка профиля ---------- */
    await evalJs(cdp, `window.__sent = [];
      NC.transport.connectCentral = function(){
        return Promise.resolve({
          maxChunk: 180,
          send: function(f){ window.__sent.push(Array.prototype.slice.call(f)); return Promise.resolve(true); },
          onFrame: function(cb){ window.__peerFrame = cb; },
          close: function(){}, isClosed: function(){ return false; }
        });
      }`);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('sync-send').click()");
    await waitFor(cdp, "window.__sent.length > 2", 15000);

    const sentInfo = await evalJs(cdp, `(function(){
      var def = new NC.sync.Deframer(), meta = null, data = null;
      window.__sent.forEach(function(f){
        var m = def.push(new Uint8Array(f));
        if (!m) return;
        if (m.type === 3) meta = JSON.parse(NC.util.fromUtf8(m.bytes));
        else if (m.type === 4) data = m.bytes;
      });
      if (!data) return 'wait';
      return NC.util.sha256(data).then(function(h){
        window.__peerFrame(NC.sync.chunk(3, 3,
          NC.util.utf8(JSON.stringify({ k: 'profile-ok', size: data.length })), 180)[0]);
        return JSON.stringify({ size: data.length, meta: meta.size, sha: NC.util.b64encode(h) === meta.sha, name: meta.name });
      });
    })()`);
    let si = null;
    try { si = JSON.parse(sentInfo); } catch (e) { /* ещё кадры идут */ }
    R.check('кадры профиля собраны и контрольная сумма совпала',
      !!si && si.size === si.meta && si.sha === true, sentInfo);
    await waitFor(cdp, "Array.from(document.querySelectorAll('#toasts .toast')).some(function(t){return /Профиль передан/.test(t.textContent)})", 20000);
    R.check('тост «Профиль передан»', true);

    /* ---------- (3) таймаут подключения (№20) ---------- */
    await evalJs(cdp, "App.syncConnectMs = 1500; NC.transport.connectCentral = function(){ return new Promise(function(){}); }");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('sync-go').click()");
    await waitFor(cdp, "document.getElementById('sync-status').classList.contains('err')", 12000);
    const terr = await evalJs(cdp, "document.getElementById('sync-status').textContent");
    R.check('бесконечное подключение прервано таймаутом с ошибкой',
      /Не удалось подключиться/.test(terr) && /2 с/.test(terr), terr);
    R.check('кнопка синхронизации снова доступна',
      await evalJs(cdp, "document.getElementById('sync-go').disabled === false"));
    await evalJs(cdp, "App.syncConnectMs = 45000");

    /* №28: сырая ошибка Chrome заменяется понятной подсказкой */
    await evalJs(cdp, "NC.transport.connectCentral = function(){ return Promise.reject(new Error('User cancelled the requestDevice() chooser.')); }");
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('sync-go').click()");
    await waitFor(cdp, "document.getElementById('sync-status').classList.contains('err')", 12000);
    const ferr = await evalJs(cdp, "document.getElementById('sync-status').textContent");
    R.check('понятный текст отмены выбора Bluetooth',
      /Устройство не выбрано/.test(ferr) && !/User cancelled/.test(ferr), ferr);

    /* ---------- (4) приём на стартовом окне ---------- */
    await evalJs(cdp, "App.vault = null; Promise.all([NC.bridge.remove('vault.nce'), NC.bridge.remove('profiles.json')])");
    await cdp.send('Page.reload');
    await sleep(3200);
    await waitFor(cdp, "!document.getElementById('scr-create').classList.contains('hidden')", 20000);

    await evalJs(cdp, `window.__inj = null;
      NC.transport.connectCentral = function(){
        return Promise.resolve({
          maxChunk: 180,
          send: function(){ return Promise.resolve(true); },
          onFrame: function(cb){ window.__inj = cb; },
          close: function(){}, isClosed: function(){ return false; }
        });
      }`);
    await nudge(cdp);
    await evalJs(cdp, "document.getElementById('cr-sync').click()");
    await waitFor(cdp, "!!document.querySelector('.pxfer-bar')", 15000);
    R.check('модалка «Вход по синхронизации» открыта',
      /Вход по синхронизации/.test(await evalJs(cdp, "document.querySelector('.modal-back .modal').innerText")));

    /* №28: поиск запускается кнопкой «Найти устройство», а не сразу */
    R.check('кнопка «Найти устройство» есть',
      await evalJs(cdp, "!!document.querySelector('.pxfer-start') && !document.querySelector('.pxfer-start').classList.contains('hidden')"));
    await nudge(cdp);
    await evalJs(cdp, "document.querySelector('.pxfer-start').click()");
    await waitFor(cdp, "typeof window.__inj === 'function'", 15000);

    await evalJs(cdp, `(function(){
      var bytes = new Uint8Array(2048);
      for (var i = 0; i < bytes.length; i++) bytes[i] = i % 251;
      window.__testBytes = bytes;
      return NC.util.sha256(bytes).then(function(h){
        var meta = NC.util.utf8(JSON.stringify({
          k: 'profile', v: 1, size: bytes.length, sha: NC.util.b64encode(h), name: 'Тестовый'
        }));
        var frames = NC.sync.chunk(3, 1, meta, 180).concat(NC.sync.chunk(4, 2, bytes, 180));
        frames.forEach(function(f){ window.__inj(f); });
        return true;
      });
    })()`);
    await waitFor(cdp, "document.querySelector('.pxfer-status') && /Профиль получен/.test(document.querySelector('.pxfer-status').textContent)", 20000);
    R.check('статус «Профиль получен»', true);
    const got = await evalJs(cdp, `NC.bridge.read('vault.nce').then(function(b){
      return b ? JSON.stringify({ len: b.length, first: b[0], last: b[b.length - 1] }) : 'null';
    })`);
    R.check('файл хранилища записан на принимающей стороне',
      got === JSON.stringify({ len: 2048, first: 0, last: 39 }), got);

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 400));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
