/* NoteClean UI — links.js
 *
 * Ссылки из предпросмотра заметки (#note-md) открываются в системном
 * браузере, а не в WebView приложения. Перед открытием — подтверждение с
 * полным адресом (настройка linkConfirm, по умолчанию включено). */
(function (global) {
  'use strict';
  var NC = global.NC;
  var App = global.App;
  var doc = global.document;

  function isExternal(u) { return /^(https?:\/\/|mailto:)/i.test(String(u || '').trim()); }

  /* 2.3: если оболочка умеет встроенный просмотрщик (порт из нашего 1.3.1),
   * http/https-ссылки открываются в нём (inapp.js), а не в системном браузере. */
  function useInApp() {
    return !!(NC.inapp && typeof NC.inapp.supported === 'function' && NC.inapp.supported());
  }

  function go(url) {
    if (useInApp()) { NC.inapp.start(url); return; }
    if (!NC.bridge.openExternal(url)) App.toast('Не удалось открыть ссылку', 'err');
  }

  function open(url) {
    if (useInApp()) { NC.inapp.open(url); return; }
    var ask = true;
    try { ask = !App.store || !!App.store.get('linkConfirm', 1); } catch (e) { /* по умолчанию спрашиваем */ }
    if (!ask) { go(url); return; }
    var body = doc.createElement('div');
    var p = doc.createElement('p');
    p.className = 'muted small';
    p.textContent = 'Ссылка откроется в браузере:';
    var u = doc.createElement('div');
    u.className = 'link-confirm-url mono';
    u.setAttribute('data-nc-notr', '');
    u.textContent = url;
    body.appendChild(p);
    body.appendChild(u);
    App.modal({
      title: 'Открыть ссылку?',
      body: body,
      actions: [
        { label: 'Отмена' },
        { label: 'Открыть', primary: true, onClick: function () { go(url); } }
      ]
    });
  }

  /* Любое нажатие по ссылке в заметке не должно уводить WebView приложения. */
  function onClick(e) {
    var a = e.target && e.target.closest ? e.target.closest('#note-md a[href]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.charAt(0) === '#') return;
    e.preventDefault();
    if ((e.type === 'click' && e.button === 0) || (e.type === 'auxclick' && e.button === 1)) {
      if (isExternal(href)) open(href);
    }
  }
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('auxclick', onClick, true);

  NC.links = { open: open };
})(typeof globalThis !== 'undefined' ? globalThis : this);
