/* NoteClean UI — inapp.js (встроенный просмотрщик ссылок)
 *
 * Ссылки http/https из предпросмотра заметок открываются ВНУТРИ приложения:
 * изолированная страница показывается дочерним WebView (Windows — отдельный
 * WebView2 без моста к данным, Android — overlay WebView без JavascriptInterface)
 * под панелью #inapp с кнопками «Назад»/«Закрыть» и адресом.
 *
 * Перед открытием показывается подтверждение с адресом ссылки; его можно
 * отключить в настройках (чекбокс #st-link-confirm → linkConfirm в профиле,
 * по умолчанию включено).
 *
 * События от нативной оболочки приходят в NC.inapp._event(ev):
 *   { t: 'url', url, canBack }   адрес/возможность «Назад» изменились
 *   { t: 'closed' }              просмотрщик закрыт (в т.ч. кнопкой «Назад» ОС)
 *   { t: 'error', msg }          не удалось открыть страницу
 *
 * Пользовательский контент (URL) не переводится: у #inapp-url стоит data-nc-notr. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App || (global.App = {});
  var doc = global.document;

  var state = { open: false, url: '', canBack: false };

  function $(id) { return doc.getElementById(id); }
  function isHttp(u) { return /^https?:\/\//i.test(String(u == null ? '' : u).trim()); }

  function renderBar() {
    var bar = $('inapp');
    if (!bar) return;
    bar.classList.toggle('hidden', !state.open);
    if (doc.body) doc.body.classList.toggle('inapp-open', state.open);
    if (!state.open) return;
    var urlEl = $('inapp-url');
    if (urlEl) {
      urlEl.textContent = state.url || '';
      urlEl.setAttribute('title', state.url || '');
    }
    var back = $('inapp-back');
    if (back) back.disabled = !state.canBack;
  }

  function toastErr(msg) {
    try { App.toast(msg || 'Не удалось открыть ссылку', 'err'); } catch (e) { /* ignore */ }
  }

  /* Есть ли в текущей оболочке нативный встроенный просмотрщик
   * (Windows — Rust/wry, Android — overlay WebView). В dev-браузере нет. */
  function supported() {
    var b = NC.bridge || {};
    if (b.platform === 'win') return !!(global.ncWin && typeof global.ncWin.openInApp === 'function');
    if (b.platform === 'android') return !!(global.ncAndroid && typeof global.ncAndroid.openInApp === 'function');
    return false;
  }

  /* Запуск просмотрщика: панель показываем сразу, нативный WebView — через мост. */
  function start(url) {
    url = String(url == null ? '' : url).trim();
    if (!isHttp(url)) return Promise.resolve(false);
    var b = NC.bridge;
    if (!supported() || !b || typeof b.openInApp !== 'function') {
      toastErr('Не удалось открыть ссылку');
      return Promise.resolve(false);
    }
    state.open = true;
    state.url = url;
    state.canBack = false;
    renderBar();
    var p;
    try { p = Promise.resolve(b.openInApp(url)); } catch (e) { p = Promise.reject(e); }
    return p.then(function (ok) {
      if (ok === false) {
        if (state.open && state.url === url) { state.open = false; state.url = ''; renderBar(); }
        toastErr('Не удалось открыть ссылку');
        return false;
      }
      return true;
    }, function (e) {
      if (state.open && state.url === url) { state.open = false; state.url = ''; renderBar(); }
      toastErr('Не удалось открыть ссылку');
      void e;
      return false;
    });
  }

  /* Подтверждение перед открытием (если не отключено в настройках). */
  function confirmOpen(url) {
    var body = doc.createElement('div');
    var p = doc.createElement('p');
    p.className = 'muted small';
    p.textContent = 'Ссылка откроется во встроенном просмотрщике внутри приложения:';
    var u = doc.createElement('div');
    u.className = 'inapp-confirm-url mono';
    u.setAttribute('data-nc-notr', '');
    u.textContent = url;
    body.appendChild(p);
    body.appendChild(u);
    var m = App.modal({
      title: 'Открыть ссылку?',
      body: body,
      actions: [
        { label: 'Отмена' },
        { label: 'Открыть', primary: true, onClick: function () { start(url); } }
      ]
    });
    void m;
  }

  function askConfirm() {
    try {
      if (!App.store) return true;
      return !!App.store.get('linkConfirm', 1);
    } catch (e) { return true; }
  }

  /* Открыть ссылку из заметки: с подтверждением или сразу (по настройке). */
  function open(url) {
    url = String(url == null ? '' : url).trim();
    if (!isHttp(url)) return false;
    if (askConfirm()) confirmOpen(url);
    else start(url);
    return true;
  }

  function close() {
    if (!state.open) return;
    state.open = false;
    state.url = '';
    state.canBack = false;
    renderBar();
    try {
      if (NC.bridge && typeof NC.bridge.closeInApp === 'function') NC.bridge.closeInApp();
    } catch (e) { /* ignore */ }
  }

  function back() {
    if (!state.open) return;
    try {
      if (NC.bridge && typeof NC.bridge.inAppBack === 'function') NC.bridge.inAppBack();
    } catch (e) { /* ignore */ }
  }

  /* События от нативной оболочки (см. шапку файла). */
  function onEvent(ev) {
    if (typeof ev === 'string') {
      try { ev = JSON.parse(ev); } catch (e) { return; }
    }
    if (!ev || typeof ev !== 'object') return;
    if (ev.t === 'url') {
      if (typeof ev.url === 'string' && ev.url) state.url = ev.url;
      state.canBack = !!ev.canBack;
      if (state.open) renderBar();
      return;
    }
    if (ev.t === 'closed') {
      state.open = false;
      state.url = '';
      state.canBack = false;
      renderBar();
      return;
    }
    if (ev.t === 'error') {
      state.open = false;
      state.url = '';
      state.canBack = false;
      renderBar();
      toastErr('Не удалось открыть ссылку');
    }
  }

  /* Перехват кликов по http/https-ссылкам в предпросмотре заметок (#note-md).
   * mailto: и якоря #… не трогаем — у них прежнее поведение. */
  function linkFromEvent(e) {
    if (!e || e.defaultPrevented) return null;
    var t = e.target;
    var a = t && t.closest ? t.closest('#note-md a[href]') : null;
    if (!a) return null;
    var href = a.getAttribute('href') || '';
    return isHttp(href) ? href : null;
  }

  doc.addEventListener('click', function (e) {
    var href = linkFromEvent(e);
    if (!href) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) {
      /* любое нажатие по http-ссылке не должно уводить основной WebView в сеть */
      e.preventDefault();
      return;
    }
    e.preventDefault();
    open(href);
  }, true);

  doc.addEventListener('auxclick', function (e) {
    var href = linkFromEvent(e);
    if (!href) return;
    e.preventDefault();
    if (e.button === 1) open(href);
  }, true);

  function init() {
    var closeBtn = $('inapp-close');
    if (closeBtn) closeBtn.addEventListener('click', function () { close(); });
    var backBtn = $('inapp-back');
    if (backBtn) backBtn.addEventListener('click', function () { back(); });
    renderBar();
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', init);
  else init();

  NC.inapp = {
    open: open,
    start: start,
    supported: supported,
    close: close,
    back: back,
    isOpen: function () { return !!state.open; },
    state: state,
    _event: onEvent
  };
  App.inapp = NC.inapp;
})(typeof globalThis !== 'undefined' ? globalThis : this);
