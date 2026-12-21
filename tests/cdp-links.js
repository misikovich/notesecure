/* NoteClean tests — cdp-links.js (порт 9371, ссылки во встроенном просмотрщике)
 *  - клик по http/https-ссылке в предпросмотре заметки открывает подтверждение
 *    с адресом («Открыть ссылку?» / Отмена / Открыть), а не системный браузер;
 *  - «Отмена» — ничего не открывается; «Открыть» — вызывается мост openInApp,
 *    показывается панель #inapp (адрес, «Назад», «Закрыть»), body.inapp-open;
 *  - события оболочки NC.inapp._event: url (адрес + canBack), closed, error;
 *  - отказ/ошибка моста — тост «Не удалось открыть ссылку», панель прячется;
 *  - настройки → «Ссылки»: чекбокс «Спрашивать перед открытием ссылок»
 *    (по умолчанию включён); выключение → ссылки открываются сразу; настройка
 *    сохраняется в профиле (переживает блокировку);
 *  - App.handleBack() и App.lock() закрывают встроенный просмотрщик;
 *  - Ctrl+клик и средняя кнопка не уводят основной WebView; mailto не перехватывается;
 *    не-http схемы (javascript:, file:, data:, mailto:, ftp:) отвергаются;
 *  - EN: панель, настройки, подтверждение, тосты переведены; адрес и пользовательский
 *    текст не переводятся; RU возвращает точный русский;
 *  - с реальным мостом (Rust-exe: NOTECLEAN_EXE) — настоящий дочерний WebView2:
 *    локальный HTTP-сервер получает запросы страницы, навигация внутри
 *    просмотрщика (url-событие), «Назад» возвращает на первую страницу,
 *    закрытие/повторное открытие, каталог data/browser создаётся только при
 *    первом открытии, основной WebView остаётся на nc://localhost;
 *  - статические проверки: host.js/main.rs/AndroidManifest/MainActivity. */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const { launch, connect, waitFor, evalJs, nudge, collectErrors, makeReporter } = require('./cdp-lib');

const PORT = 9371;
const PW = 'links-pass-12345';
const R = makeReporter('cdp-links');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ROOT = path.join(__dirname, '..');

function readFileSafe(p) { try { return fs.readFileSync(p, 'utf8'); } catch (e) { return ''; } }

(async () => {
  /* локальный HTTP-сервер для проверки реального дочернего WebView2 */
  const hits = [];
  const srv = http.createServer((req, res) => {
    hits.push(req.url);
    const body = req.url === '/page2'
      ? '<!doctype html><meta charset="utf-8"><title>page2</title><h1>Вторая страница</h1><a href="/">на первую</a>'
      : '<!doctype html><meta charset="utf-8"><title>page1</title><h1>Первая страница</h1><a href="/page2">на вторую</a>';
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(body);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const srvPort = srv.address().port;
  const base = 'http://127.0.0.1:' + srvPort;
  const urlLocal = base + '/';
  const urlLocal2 = base + '/page2';
  const urlEx = 'https://example.com/page?a=1&b=2';

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nc-links-'));
  const app = launch({ port: PORT, dataDir });
  const errs = [];
  let cdp = null;
  const ev = (expr) => evalJs(cdp, expr);
  const q = (expr) => ev(expr).then((s) => JSON.parse(s));
  const toastText = () => ev("document.getElementById('toasts') ? document.getElementById('toasts').innerText : ''");
  const inappVisible = () => ev("!document.getElementById('inapp').classList.contains('hidden')");
  const modalTitle = () => ev("(function(){var h=document.querySelector('#modals .modal h3');return h?h.textContent:'';})()");
  const modalButtons = () => q("JSON.stringify(Array.from(document.querySelectorAll('#modals .modal .actions button')).map(function(b){return b.textContent.trim();}))");
  async function clickModalBtn(i) {
    await ev("(function(){var b=document.querySelectorAll('#modals .modal .actions button')[" + i + "]; if(b) b.click(); return !!b;})()");
    await sleep(150);
  }
  async function clickLink(sel) {
    return ev("(function(){var a=document.querySelector(" + JSON.stringify(sel) + "); if(!a) return false; a.click(); return true;})()");
  }
  async function closeCtxTop() {
    await ev("(function(){var b=document.querySelector('#inapp-close'); if(b) b.click(); return true;})()");
    await sleep(200);
  }

  try {
    await sleep(2500);
    ({ cdp } = await connect(PORT));
    collectErrors(cdp).forEach((e) => errs.push(e));

    /* ---------- создание хранилища ---------- */
    await waitFor(cdp, "document.getElementById('scr-create') && !document.getElementById('scr-create').classList.contains('hidden')");
    await ev("document.getElementById('cr-pw1').value='" + PW + "';" +
             "document.getElementById('cr-pw2').value='" + PW + "';");
    await nudge(cdp);
    await ev("document.getElementById('cr-go').click()");
    await waitFor(cdp, "App.store !== null", 25000);
    await sleep(400);

    /* заметка со ссылками */
    await ev(`(function(){
      App.store.createNote({ title: 'Заметка со ссылками',
        body: 'Смотри [Локальная](${urlLocal}) и [Пример](${urlEx}) и [почта](mailto:a@b.c)' });
      App.save(true);
      App.navigate('notes');
      NC.ui.render('notes', true);
      return true;
    })()`);
    await sleep(350);
    await ev("(function(){var c=document.querySelector('#note-cards .note-card'); if(c) c.click(); return !!c;})()");
    await sleep(300);
    await ev("(function(){var md=document.getElementById('note-md'); if(md && md.classList.contains('hidden')){var b=document.getElementById('note-preview'); if(b) b.click();} return true;})()");
    await waitFor(cdp, "!!document.querySelector('#note-md a[href=\"" + urlLocal + "\"]')", 8000);
    await sleep(200);
    const linksInfo = await q(`JSON.stringify(Array.from(document.querySelectorAll('#note-md a[href]')).map(function(a){return a.getAttribute('href');}))`);
    R.check('в предпросмотре заметки есть ссылки http/https и mailto', linksInfo.indexOf(urlLocal) >= 0 &&
      linksInfo.indexOf(urlEx) >= 0 && linksInfo.indexOf('mailto:a@b.c') >= 0, JSON.stringify(linksInfo));

    const realBridge = await ev("typeof window.ncWin !== 'undefined' && typeof window.ncWin.openInApp === 'function'");
    const origHref = await ev('location.href');

    /* ---------- заглушка моста для проверки UI-логики (в обеих ветках) ---------- */
    await ev(`(function(){
      window.__origBridge = { open: NC.bridge.openInApp, close: NC.bridge.closeInApp, back: NC.bridge.inAppBack };
      window.__inapp = { calls: [], closed: 0, back: 0, mode: 'ok' };
      NC.bridge.openInApp = function (url) {
        window.__inapp.calls.push(String(url));
        if (window.__inapp.mode === 'fail') return Promise.resolve(false);
        if (window.__inapp.mode === 'throw') return Promise.reject(new Error('нет просмотрщика'));
        return Promise.resolve(true);
      };
      NC.bridge.closeInApp = function () {
        window.__inapp.closed++;
        if (typeof window.__origBridge.close === 'function') {
          try { var r = window.__origBridge.close(); if (r && r.catch) r.catch(function(){}); } catch (e) {}
        }
      };
      NC.bridge.inAppBack = function () { window.__inapp.back++; };
      return true;
    })()`);

    /* ================= (1) подтверждение по умолчанию ================= */
    R.check('по умолчанию подтверждение включено: store.linkConfirm = 1', (await ev("App.store.get('linkConfirm', 1)")) === 1);
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(250);
    const m1 = await q(`JSON.stringify({
      has: !!document.querySelector('#modals .modal'),
      title: (document.querySelector('#modals .modal h3') || {}).textContent || '',
      body: (document.querySelector('#modals .modal') || {}).innerText || '',
      url: (document.querySelector('#modals .modal .inapp-confirm-url') || {}).textContent || '',
      urlNotr: !!(document.querySelector('#modals .modal .inapp-confirm-url') || {}).closest && document.querySelector('#modals .modal .inapp-confirm-url').hasAttribute('data-nc-notr'),
      btns: Array.from(document.querySelectorAll('#modals .modal .actions button')).map(function(b){return b.textContent.trim();}),
      calls: window.__inapp.calls, visible: !document.getElementById('inapp').classList.contains('hidden')
    })`);
    R.check('клик по http-ссылке: модалка «Открыть ссылку?» с адресом и кнопками Отмена / Открыть; просмотрщик ещё не открыт',
      m1.has && m1.title === 'Открыть ссылку?' && m1.url === urlEx && m1.urlNotr &&
      /встроенном просмотрщике внутри приложения/.test(m1.body) &&
      JSON.stringify(m1.btns) === JSON.stringify(['Отмена', 'Открыть']) &&
      m1.calls.length === 0 && m1.visible === false, JSON.stringify(m1).slice(0, 400));

    /* Отмена — ничего не происходит */
    await clickModalBtn(0);
    const m1c = await q("JSON.stringify({has:!!document.querySelector('#modals .modal'), calls:window.__inapp.calls, visible:!document.getElementById('inapp').classList.contains('hidden'), href:location.href})");
    R.check('«Отмена»: модалка закрыта, openInApp не вызывался, панель скрыта, основной WebView не ушёл по ссылке',
      !m1c.has && m1c.calls.length === 0 && m1c.visible === false && m1c.href === origHref, JSON.stringify(m1c));

    /* ================= (2) «Открыть» — панель и события ================= */
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(200);
    await clickModalBtn(1);
    await sleep(250);
    const s1 = await q(`JSON.stringify({
      calls: window.__inapp.calls, has: !!document.querySelector('#modals .modal'),
      vis: !document.getElementById('inapp').classList.contains('hidden'),
      cls: document.body.classList.contains('inapp-open'),
      url: document.getElementById('inapp-url').textContent,
      urlNotr: document.getElementById('inapp-url').hasAttribute('data-nc-notr'),
      backDisabled: document.getElementById('inapp-back').disabled,
      barH: document.getElementById('inapp-bar').getBoundingClientRect().height,
      barTop: document.getElementById('inapp').getBoundingClientRect().top,
      barW: document.getElementById('inapp').getBoundingClientRect().width, iw: window.innerWidth,
      href: location.href
    })`);
    R.check('«Открыть»: openInApp(url) вызван; панель #inapp видна (адрес, «Назад» недоступна, высота 52px, во всю ширину), body.inapp-open',
      s1.calls.length === 1 && s1.calls[0] === urlEx && !s1.has && s1.vis && s1.cls && s1.url === urlEx && s1.urlNotr &&
      s1.backDisabled === true && Math.abs(s1.barH - 52) <= 0.6 && Math.abs(s1.barTop) <= 0.6 && Math.abs(s1.barW - s1.iw) <= 1 &&
      s1.href === origHref, JSON.stringify(s1).slice(0, 400));

    /* событие url от оболочки */
    await ev("NC.inapp._event({t:'url', url:'https://example.com/next?x=1', canBack:true})");
    await sleep(150);
    const s2 = await q("JSON.stringify({url:document.getElementById('inapp-url').textContent, backDisabled:document.getElementById('inapp-back').disabled, vis:!document.getElementById('inapp').classList.contains('hidden')})");
    R.check('событие {t:"url", canBack:true}: адрес в панели обновлён, «Назад» активна',
      s2.url === 'https://example.com/next?x=1' && s2.backDisabled === false && s2.vis, JSON.stringify(s2));

    /* кнопка «Назад» → inAppBack */
    await ev("document.getElementById('inapp-back').click()");
    await sleep(120);
    R.check('кнопка «Назад» вызывает мост inAppBack', (await ev("window.__inapp.back")) === 1);

    /* кнопка «Закрыть» → closeInApp, панель скрыта */
    await ev("document.getElementById('inapp-close').click()");
    await sleep(200);
    const s3 = await q("JSON.stringify({closed:window.__inapp.closed, vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), open:NC.inapp.isOpen()})");
    R.check('кнопка «Закрыть»: closeInApp вызван, панель и body.inapp-open убраны, состояние сброшено',
      s3.closed === 1 && s3.vis === false && s3.cls === false && s3.open === false, JSON.stringify(s3));

    /* события closed/error/url на закрытом просмотрщике */
    await ev("NC.inapp._event({t:'url', url:'https://hidden.example/', canBack:true})");
    const s4a = await inappVisible();
    await ev("NC.inapp._event({t:'closed'})");
    await sleep(100);
    R.check('событие url при закрытом просмотрщике не показывает панель; closed оставляет её скрытой', s4a === false && (await inappVisible()) === false);

    /* ================= (3) ошибки моста ================= */
    await ev("window.__inapp.mode = 'fail'");
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(200);
    await clickModalBtn(1);
    await sleep(250);
    const e1 = await q("JSON.stringify({vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), toast:document.getElementById('toasts').innerText, open:NC.inapp.isOpen(), calls:window.__inapp.calls.length})");
    R.check('openInApp вернул false: панель скрыта, состояние сброшено, тост «Не удалось открыть ссылку»',
      e1.vis === false && e1.cls === false && /Не удалось открыть ссылку/.test(e1.toast) && e1.open === false && e1.calls === 2, JSON.stringify(e1));

    await sleep(200);
    await ev("window.__inapp.mode = 'throw'");
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(200);
    await clickModalBtn(1);
    await sleep(300);
    const e2 = await q("JSON.stringify({vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), toast:document.getElementById('toasts').innerText, open:NC.inapp.isOpen()})");
    R.check('openInApp отклонён (reject): панель скрыта, тост «Не удалось открыть ссылку»',
      e2.vis === false && e2.cls === false && /Не удалось открыть ссылку/.test(e2.toast) && e2.open === false, JSON.stringify(e2));

    /* событие error от оболочки */
    await ev("window.__inapp.mode = 'ok'; NC.inapp.start('https://example.com/ev-err')");
    await sleep(200);
    const beforeErr = await inappVisible();
    await ev("NC.inapp._event({t:'error', msg:'net'})");
    await sleep(150);
    const e3 = await q("JSON.stringify({vis:!document.getElementById('inapp').classList.contains('hidden'), toast:document.getElementById('toasts').innerText, open:NC.inapp.isOpen()})");
    R.check('событие {t:"error"}: панель закрыта, тост «Не удалось открыть ссылку»',
      beforeErr === true && e3.vis === false && /Не удалось открыть ссылку/.test(e3.toast) && e3.open === false, JSON.stringify(e3));

    /* ================= (4) схемы, Ctrl+клик, средняя кнопка, mailto ================= */
    const schemes = await q(`(async function(){
      var out = {};
      out.javascript = NC.inapp.open('javascript:alert(1)');
      out.file = NC.inapp.open('file:///C:/Windows/win.ini');
      out.mailto = NC.inapp.open('mailto:a@b.c');
      out.data = NC.inapp.open('data:text/html,<b>x</b>');
      out.ftp = NC.inapp.open('ftp://example.com/x');
      out.empty = NC.inapp.open('');
      try { await window.__origBridge.open('javascript:alert(1)'); out.bridgeJs = 'resolved'; } catch (e) { out.bridgeJs = 'rejected'; }
      out.startJs = await NC.inapp.start('javascript:alert(1)');
      out.startFtp = await NC.inapp.start('ftp://example.com/');
      out.calls = window.__inapp.calls.length;
      out.visible = !document.getElementById('inapp').classList.contains('hidden');
      return JSON.stringify(out);
    })()`);
    R.check('не-http схемы (javascript:, file:, mailto:, data:, ftp:, пусто) отвергаются без модалки и без вызова моста',
      schemes.javascript === false && schemes.file === false && schemes.mailto === false && schemes.data === false &&
      schemes.ftp === false && schemes.empty === false && schemes.bridgeJs === 'rejected' &&
      schemes.startJs === false && schemes.startFtp === false && schemes.calls === 4 && schemes.visible === false,
      JSON.stringify(schemes));

    /* Ctrl+клик по http-ссылке: default предотвращён, но ничего не открывается */
    const ctrl = await q(`JSON.stringify((function(){
      var a = document.querySelector('#note-md a[href="${urlEx}"]');
      var before = window.__inapp.calls.length;
      var e = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true });
      a.dispatchEvent(e);
      return { dp: e.defaultPrevented, modal: !!document.querySelector('#modals .modal'), calls: window.__inapp.calls.length - before,
               visible: !document.getElementById('inapp').classList.contains('hidden') };
    })())`);
    R.check('Ctrl+клик по http-ссылке: переход по умолчанию предотвращён, модалка/просмотрщик не открываются',
      ctrl.dp === true && ctrl.modal === false && ctrl.calls === 0 && ctrl.visible === false, JSON.stringify(ctrl));

    /* средняя кнопка (auxclick button=1) — как открытие (с подтверждением) */
    await ev(`(function(){
      var a = document.querySelector('#note-md a[href="${urlEx}"]');
      var e = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 });
      a.dispatchEvent(e);
      window.__auxDp = e.defaultPrevented;
      return true;
    })()`);
    await sleep(200);
    const aux = await q("JSON.stringify({dp:window.__auxDp, title:(document.querySelector('#modals .modal h3')||{}).textContent||''})");
    R.check('средняя кнопка по http-ссылке: auxclick предотвращён, показано подтверждение',
      aux.dp === true && aux.title === 'Открыть ссылку?', JSON.stringify(aux));
    await clickModalBtn(0);

    /* mailto: не перехватывается (событие доходит до bubble-фазы без preventDefault от inapp) */
    const mail = await q(`JSON.stringify((function(){
      var a = document.createElement('a');
      a.href = 'mailto:test@example.com'; a.textContent = 'mailto-test';
      var md = document.getElementById('note-md');
      md.appendChild(a);
      var seen = null;
      function guard(e) { seen = { dp: e.defaultPrevented }; e.preventDefault(); window.removeEventListener('click', guard, false); }
      window.addEventListener('click', guard, false);
      a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      a.remove();
      return { seen: seen, modal: !!document.querySelector('#modals .modal'), visible: !document.getElementById('inapp').classList.contains('hidden') };
    })())`);
    R.check('mailto:-ссылка не перехватывается встроенным просмотрщиком (inapp не вызывает preventDefault)',
      mail.seen && mail.seen.dp === false && mail.modal === false && mail.visible === false, JSON.stringify(mail));

    /* внешний http-адрес: NC.bridge.openInApp с stubbed «ok» → кнопка «Назад»/и т.п. */
    await ev("window.__inapp.mode = 'ok'");

    /* ================= (5) настройки: переключатель подтверждения ================= */
    await ev("App.navigate('settings')");
    await sleep(350);
    const st1 = await q(`JSON.stringify({
      panel: !!document.getElementById('st-links-panel'),
      title: (document.querySelector('#st-links-panel .panel-title') || {}).textContent || '',
      checked: document.getElementById('st-link-confirm').checked,
      label: document.getElementById('st-link-confirm').closest('label').textContent.trim(),
      note: document.getElementById('st-link-note').textContent,
      desc: (document.querySelector('#st-links-panel p') || {}).textContent || ''
    })`);
    R.check('Настройки → панель «Ссылки»: чекбокс «Спрашивать перед открытием ссылок» включён, пояснение «Включено: …»',
      st1.panel && st1.title === 'Ссылки' && st1.checked === true && st1.label === 'Спрашивать перед открытием ссылок' &&
      st1.note === 'Включено: перед открытием ссылки показывается подтверждение с её адресом.' &&
      /встроенном просмотрщике внутри приложения/.test(st1.desc), JSON.stringify(st1));

    /* выключаем */
    await ev("(function(){var cb=document.getElementById('st-link-confirm'); cb.checked=false; cb.dispatchEvent(new Event('change')); return true;})()");
    await sleep(250);
    const st2 = await q("JSON.stringify({val:App.store.get('linkConfirm', 1), note:document.getElementById('st-link-note').textContent, toast:document.getElementById('toasts').innerText})");
    R.check('выключение: store.linkConfirm = 0, пояснение «Выключено: …», тост «Подтверждение ссылок выключено»',
      st2.val === 0 && st2.note === 'Выключено: ссылки открываются сразу, без подтверждения.' &&
      /Подтверждение ссылок выключено/.test(st2.toast), JSON.stringify(st2));

    /* сохраняем и проверяем, что значение переживает блокировку */
    await ev("App.save(true)");
    await sleep(400);
    await ev("App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 25000);
    await sleep(300);
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(400);
    R.check('настройка сохраняется в профиле: после блокировки/входа linkConfirm = 0', (await ev("App.store.get('linkConfirm', 1)")) === 0);

    /* ссылка открывается сразу, без модалки */
    await ev("App.navigate('notes'); NC.ui.render('notes', true);");
    await sleep(250);
    await ev("(function(){var c=document.querySelector('#note-cards .note-card'); if(c) c.click(); return !!c;})()");
    await sleep(300);
    await ev("(function(){var md=document.getElementById('note-md'); if(md && md.classList.contains('hidden')){var b=document.getElementById('note-preview'); if(b) b.click();} return true;})()");
    await waitFor(cdp, "!!document.querySelector('#note-md a[href=\"" + urlEx + "\"]')", 8000);
    await sleep(200);
    const callsBefore = await ev("window.__inapp.calls.length");
    await sleep(700); /* даём возможному тосту исчезнуть */
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(250);
    const st3 = await q("JSON.stringify({modal:!!document.querySelector('#modals .modal'), calls:window.__inapp.calls.length, last:window.__inapp.calls[window.__inapp.calls.length-1], vis:!document.getElementById('inapp').classList.contains('hidden'), url:document.getElementById('inapp-url').textContent, cls:document.body.classList.contains('inapp-open')})");
    R.check('подтверждение выключено: клик по ссылке сразу вызывает openInApp и показывает панель, без модалки',
      st3.modal === false && st3.calls === callsBefore + 1 && st3.last === urlEx && st3.vis === true &&
      st3.url === urlEx && st3.cls === true, JSON.stringify(st3));

    /* ================= (6) App.handleBack и App.lock закрывают просмотрщик ================= */
    const closedBefore = await ev("window.__inapp.closed");
    await ev("App.handleBack()");
    await sleep(200);
    const hb = await q("JSON.stringify({closed:window.__inapp.closed, vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), open:NC.inapp.isOpen()})");
    R.check('App.handleBack(): при открытом просмотрщике закрывает его (closeInApp), панель и класс убраны',
      hb.closed === closedBefore + 1 && hb.vis === false && hb.cls === false && hb.open === false, JSON.stringify(hb));

    await ev("NC.inapp.start('https://example.com/for-lock')");
    await sleep(200);
    const lockVis = await inappVisible();
    const closedBefore2 = await ev("window.__inapp.closed");
    await ev("App.lock(false)");
    await waitFor(cdp, "!document.getElementById('scr-lock').classList.contains('hidden') && App.vault === null", 25000);
    await sleep(300);
    const lk = await q("JSON.stringify({closed:window.__inapp.closed, vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), open:NC.inapp.isOpen()})");
    R.check('App.lock(): встроенный просмотрщик закрывается до экрана блокировки (closeInApp, панель скрыта)',
      lockVis === true && lk.closed === closedBefore2 + 1 && lk.vis === false && lk.cls === false && lk.open === false, JSON.stringify(lk));

    /* вход обратно */
    await nudge(cdp);
    await ev("document.getElementById('lk-pw').value=" + JSON.stringify(PW) + ";document.getElementById('lk-go').click()");
    await waitFor(cdp, "App.store !== null && App._lkBusy === false", 30000);
    await sleep(400);
    await ev("App.navigate('notes'); NC.ui.render('notes', true);");
    await sleep(250);
    await ev("(function(){var c=document.querySelector('#note-cards .note-card'); if(c) c.click(); return !!c;})()");
    await sleep(300);
    await ev("(function(){var md=document.getElementById('note-md'); if(md && md.classList.contains('hidden')){var b=document.getElementById('note-preview'); if(b) b.click();} return true;})()");
    await waitFor(cdp, "!!document.querySelector('#note-md a[href=\"" + urlEx + "\"]')", 8000);
    await sleep(200);

    /* ================= (7) EN / RU ================= */
    await ev("NC.i18n.apply('en')");
    await sleep(250);
    await ev("App.navigate('settings')");
    await sleep(350);
    const en1 = await q(`JSON.stringify({
      title: (document.querySelector('#st-links-panel .panel-title') || {}).textContent || '',
      label: document.getElementById('st-link-confirm').closest('label').textContent.trim(),
      note: document.getElementById('st-link-note').textContent,
      desc: (document.querySelector('#st-links-panel p') || {}).textContent || '',
      otherLink: Array.from(document.querySelectorAll('#st-links-panel p')).map(function(p){return p.textContent;}).join(' ')
    })`);
    R.check('EN: панель «Links», «Ask before opening links», пояснение «Disabled: links open immediately, without confirmation.» переведены',
      en1.title === 'Links' && en1.label === 'Ask before opening links' &&
      en1.note === 'Disabled: links open immediately, without confirmation.' &&
      /built-in viewer inside the app/.test(en1.desc) && /link address is shown before opening/.test(en1.otherLink),
      JSON.stringify(en1).slice(0, 420));

    /* переключаем в EN: тосты и пояснение на английском */
    await ev("(function(){var cb=document.getElementById('st-link-confirm'); cb.checked=true; cb.dispatchEvent(new Event('change')); return true;})()");
    await sleep(300);
    const en2 = await q("JSON.stringify({val:App.store.get('linkConfirm', 1), note:document.getElementById('st-link-note').textContent, toast:document.getElementById('toasts').innerText})");
    R.check('EN: включение — тост «Link confirmation enabled» и пояснение «Enabled: a confirmation with the link address is shown before opening.»',
      en2.val === 1 && en2.note === 'Enabled: a confirmation with the link address is shown before opening.' &&
      /Link confirmation enabled/.test(en2.toast), JSON.stringify(en2));

    /* подтверждение в EN */
    await ev("App.navigate('notes'); NC.ui.render('notes', true);");
    await sleep(250);
    await ev("(function(){var c=document.querySelector('#note-cards .note-card'); if(c) c.click(); return !!c;})()");
    await sleep(300);
    await ev("(function(){var md=document.getElementById('note-md'); if(md && md.classList.contains('hidden')){var b=document.getElementById('note-preview'); if(b) b.click();} return true;})()");
    await waitFor(cdp, "!!document.querySelector('#note-md a[href=\"" + urlEx + "\"]')", 8000);
    await sleep(200);
    await ev("NC.inapp.start('https://example.com/en-toolbar')");
    await sleep(250);
    const en3 = await q(`JSON.stringify({
      url: document.getElementById('inapp-url').textContent,
      aria: document.getElementById('inapp-bar').getAttribute('aria-label'),
      backTitle: document.getElementById('inapp-back').getAttribute('title'),
      closeTitle: document.getElementById('inapp-close').getAttribute('title'),
      btns: [document.getElementById('inapp-back').textContent.trim(), document.getElementById('inapp-close').textContent.trim()]
    })`);
    R.check('EN: панель просмотрщика — aria-label «Built-in viewer», title «Back»/«Close», адрес не переведён',
      en3.aria === 'Built-in viewer' && en3.backTitle === 'Back' && en3.closeTitle === 'Close' && en3.url === 'https://example.com/en-toolbar', JSON.stringify(en3));
    await closeCtxTop();

    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(300);
    const en4 = await q(`JSON.stringify({
      title: (document.querySelector('#modals .modal h3') || {}).textContent || '',
      text: (document.querySelector('#modals .modal') || {}).innerText || '',
      url: (document.querySelector('#modals .modal .inapp-confirm-url') || {}).textContent || '',
      btns: Array.from(document.querySelectorAll('#modals .modal .actions button')).map(function(b){return b.textContent.trim();})
    })`);
    R.check('EN: подтверждение — «Open link?», «The link will open in the built-in viewer inside the app:», кнопки Cancel / Open, адрес не переведён',
      en4.title === 'Open link?' && /The link will open in the built-in viewer inside the app:/.test(en4.text) &&
      JSON.stringify(en4.btns) === JSON.stringify(['Cancel', 'Open']) && en4.url === urlEx, JSON.stringify(en4).slice(0, 400));
    await clickModalBtn(0);

    /* ошибка в EN */
    await ev("window.__inapp.mode = 'throw'");
    await sleep(300);
    await clickLink('#note-md a[href="' + urlEx + '"]');
    await sleep(250);
    await clickModalBtn(1);
    await sleep(350);
    R.check('EN: тост ошибки «Could not open the link»', /Could not open the link/.test(await toastText()), await toastText());
    await ev("window.__inapp.mode = 'ok'");

    /* RU обратно */
    await sleep(600);
    await ev("NC.i18n.apply('ru')");
    await sleep(300);
    await ev("App.navigate('settings')");
    await sleep(300);
    const ru1 = await q(`JSON.stringify({
      title: (document.querySelector('#st-links-panel .panel-title') || {}).textContent || '',
      label: document.getElementById('st-link-confirm').closest('label').textContent.trim(),
      note: document.getElementById('st-link-note').textContent,
      backTitle: document.getElementById('inapp-back').getAttribute('title'),
      closeTitle: document.getElementById('inapp-close').getAttribute('title'),
      aria: document.getElementById('inapp-bar').getAttribute('aria-label')
    })`);
    R.check('RU обратно: «Ссылки», «Спрашивать перед открытием ссылок», пояснение, «Назад»/«Закрыть»/«Встроенный просмотрщик»',
      ru1.title === 'Ссылки' && ru1.label === 'Спрашивать перед открытием ссылок' &&
      ru1.note === 'Включено: перед открытием ссылки показывается подтверждение с её адресом.' &&
      ru1.backTitle === 'Назад' && ru1.closeTitle === 'Закрыть' && ru1.aria === 'Встроенный просмотрщик', JSON.stringify(ru1));

    /* ================= (8) реальный мост (Rust-exe): дочерний WebView2 ================= */
    if (realBridge) {
      /* возвращаем настоящие методы моста */
      await ev("(function(){ NC.bridge.openInApp = window.__origBridge.open; NC.bridge.closeInApp = window.__origBridge.close; NC.bridge.inAppBack = window.__origBridge.back; return true; })()");
      const browserDir = path.join(dataDir, 'data', 'browser');
      const existedBefore = fs.existsSync(browserDir);
      hits.length = 0;
      await ev("NC.inapp.start(" + JSON.stringify(urlLocal) + ")");
      let gotRoot = false;
      for (let i = 0; i < 40 && !gotRoot; i++) { await sleep(250); gotRoot = hits.indexOf('/') >= 0; }
      await sleep(400);
      const r1 = await q("JSON.stringify({vis:!document.getElementById('inapp').classList.contains('hidden'), url:document.getElementById('inapp-url').textContent, open:NC.inapp.isOpen()})");
      R.check('Rust: реальный дочерний WebView2 загрузил локальную страницу (сервер получил GET /), панель показывает адрес',
        gotRoot && r1.vis && r1.open && r1.url === urlLocal, JSON.stringify({ gotRoot, hits: hits.slice(), r1 }));
      R.check('Rust: каталог data/browser (изолированный WebContext) создаётся только при первом открытии ссылки',
        existedBefore === false && fs.existsSync(browserDir), JSON.stringify({ existedBefore, now: fs.existsSync(browserDir) }));

      /* переход по второй ссылке в том же просмотрщике */
      hits.length = 0;
      const open2 = await ev("NC.bridge.openInApp(" + JSON.stringify(urlLocal2) + ")");
      let got2 = false;
      for (let i = 0; i < 40 && !got2; i++) { await sleep(250); got2 = hits.indexOf('/page2') >= 0; }
      let urlOk = false;
      try { await waitFor(cdp, "document.getElementById('inapp-url').textContent === " + JSON.stringify(urlLocal2), 8000); urlOk = true; } catch (e) { urlOk = false; }
      R.check('Rust: повторный openInApp переводит тот же дочерний WebView на другую страницу (GET /page2), событие url обновляет адрес',
        open2 === true && got2 && urlOk, JSON.stringify({ open2, hits: hits.slice(), url: await ev("document.getElementById('inapp-url').textContent") }));

      /* «Назад» */
      hits.length = 0;
      await ev("(function(){ var b = document.getElementById('inapp-back'); if (b && !b.disabled) b.click(); else NC.inapp.back(); return true; })()");
      let gotBack = false;
      for (let i = 0; i < 40 && !gotBack; i++) { await sleep(250); gotBack = hits.indexOf('/') >= 0 && hits.indexOf('/page2') < 0; }
      let backUrlOk = false;
      try { await waitFor(cdp, "document.getElementById('inapp-url').textContent === " + JSON.stringify(urlLocal), 8000); backUrlOk = true; } catch (e) { backUrlOk = false; }
      R.check('Rust: «Назад» в просмотрщике возвращает на первую страницу (GET /), адрес в панели снова первый',
        gotBack && backUrlOk, JSON.stringify({ hits: hits.slice(), url: await ev("document.getElementById('inapp-url').textContent"), backUrlOk }));

      /* закрытие и повторное открытие (новый дочерний WebView) */
      await ev("NC.inapp.close()");
      await sleep(500);
      const r4 = await q("JSON.stringify({vis:!document.getElementById('inapp').classList.contains('hidden'), cls:document.body.classList.contains('inapp-open'), open:NC.inapp.isOpen(), href:location.href})");
      R.check('Rust: закрытие просмотрщика убирает панель; основной WebView остался на nc://localhost (не ушёл по ссылке)',
        r4.vis === false && r4.cls === false && r4.open === false && r4.href === origHref, JSON.stringify(r4));
      hits.length = 0;
      await ev("NC.inapp.start(" + JSON.stringify(urlLocal2) + ")");
      let gotAgain = false;
      for (let i = 0; i < 40 && !gotAgain; i++) { await sleep(250); gotAgain = hits.indexOf('/page2') >= 0; }
      R.check('Rust: повторное открытие после закрытия снова создаёт просмотрщик и грузит страницу', gotAgain, JSON.stringify(hits.slice()));
      await ev("NC.inapp.close()");
      await sleep(300);
      R.check('Rust: закрытие после повторного открытия прошло без ошибок', (await inappVisible()) === false);
    } else {
      console.log('INFO  реальный мост ncWin.openInApp не найден (Electron dev) — секция Rust-просмотрщика пропущена');
    }

    /* ================= (9) статические проверки исходников ================= */
    const hostJs = readFileSafe(path.join(ROOT, 'Note_clean_(rust)', 'host', 'host.js'));
    const mainRs = readFileSafe(path.join(ROOT, 'Note_clean_(rust)', 'src', 'main.rs'));
    const manifest = readFileSafe(path.join(ROOT, 'Note_clean_(android)', 'app', 'src', 'main', 'AndroidManifest.xml'));
    const activity = readFileSafe(path.join(ROOT, 'Note_clean_(android)', 'app', 'src', 'main', 'java', 'local', 'noteclean', 'MainActivity.java'));
    const indexHtml = readFileSafe(path.join(ROOT, 'shared', 'ui', 'index.html'));
    R.check('host.js: ncWin.openInApp/closeInApp/inAppBack → rpc inAppOpen/inAppClose/inAppBack; main.rs: UEvent InApp* + build_as_child + with_bounds + WebContext::new(Some(dir))',
      /openInApp: function \(url\)/.test(hostJs) && /rpc\('inAppOpen'/.test(hostJs) &&
      /closeInApp: function/.test(hostJs) && /rpc\('inAppClose'/.test(hostJs) && /rpc\('inAppBack'/.test(hostJs) &&
      /InAppOpen\(String, u64\)/.test(mainRs) && /build_as_child\(&window\)/.test(mainRs) &&
      /WebViewBuilder::new_with_web_context\(ctx\)/.test(mainRs) && /with_bounds\(bounds\)/.test(mainRs) &&
      /WebContext::new\(Some\(dir\)\)/.test(mainRs) && /WindowEvent::Resized/.test(mainRs) &&
      /NewWindowResponse::Deny/.test(mainRs) && /PermissionResponse::Deny/.test(mainRs));
    R.check('AndroidManifest: INTERNET + usesCleartextTraffic=true (только для встроенного просмотрщика); MainActivity: overlay browser WebView, без addJavascriptInterface у него, onBackPressed/onDestroy',
      /android\.permission\.INTERNET/.test(manifest) && /android:usesCleartextTraffic="true"/.test(manifest) &&
      /private WebView browser;/.test(activity) && /void openInApp\(final String url\)/.test(activity) &&
      /private void closeInAppView\(\)/.test(activity) && /browser\.canGoBack\(\)/.test(activity) &&
      /closeInAppView\(\);\s*\r?\n\s*if \(web != null\) web\.destroy\(\)/.test(activity) &&
      (activity.match(/addJavascriptInterface/g) || []).length === 1 &&
      /web\.addJavascriptInterface\(bridge, "ncAndroid"\)/.test(activity) &&
      !/\bb\.addJavascriptInterface/.test(activity) && !/browser\.addJavascriptInterface/.test(activity));
    R.check('index.html: панель #inapp (Назад/адрес/Закрыть), панель настроек #st-links-panel с #st-link-confirm, скрипт inapp.js после notes.js',
      /id="inapp"/.test(indexHtml) && /id="inapp-back"/.test(indexHtml) && /id="inapp-url"[^>]*data-nc-notr/.test(indexHtml) &&
      /id="inapp-close"/.test(indexHtml) && /id="st-links-panel"/.test(indexHtml) && /id="st-link-confirm"/.test(indexHtml) &&
      /src="notes\.js"><\/script>\s*<script src="noteimport\.js"><\/script>\s*<script src="inapp\.js"><\/script>/.test(indexHtml));

    R.check('CONSOLE_ERRORS пуст', errs.length === 0, errs.join('; ').slice(0, 300));
    cdp.ws.close();
  } catch (e) {
    R.check('исключение в ходе пробы', false, e.message + ' ' + (e.stack || '').split('\n')[1]);
  } finally {
    try { app.proc.kill(); } catch (e) { /* ignore */ }
    try { srv.close(); } catch (e) { /* ignore */ }
    await sleep(400);
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }
  process.exit(R.summary() ? 0 : 1);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
