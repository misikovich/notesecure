/* NoteClean UI — haptics.js (1.3.0)
 * Тактильный отклик в духе Material 3 / Google Pixel.
 *
 * Короткие системные вибрации подтверждают осмысленные действия:
 *   tick      — переход по разделам, выбор заметки/папки/строки таблицы;
 *   click     — обычная кнопка, FAB «＋», пункт меню;
 *   toggle    — чекбокс, радио, переключатель;
 *   longpress — начало перетаскивания (карточка заметки, узел паутины);
 *   confirm   — успешное действие (сохранено, импортировано, порядок изменён);
 *   reject    — ошибка (тост с ошибкой, запрещённое действие);
 *   edge      — граница: окончание перетаскивания, ручка-сплиттер;
 *   drag      — перемещение (зарезервировано для будущих жестов).
 *
 * Отклик ОТКЛЮЧАЕМ в настройках (Android): галка «Вибрация при действиях».
 * Настройка хранится ЛОКАЛЬНО на устройстве (localStorage), не входит в
 * профиль и не синхронизируется между устройствами. Нативно проверяются
 * наличие вибромотора и системная настройка «Вибрация при касании»;
 * на Windows/в браузере модуль молча ничего не делает.
 *
 * Частоты ограничены по видам (MIN): двойной pointerdown+change не даёт
 * двух толчков подряд, а быстрый набор в таблице не «трещит» мотором. */
(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});
  var H = (NC.haptics = {});
  var KEY = 'nc.haptics';
  var MIN = {
    tick: 26, click: 34, toggle: 46, longpress: 70,
    confirm: 70, reject: 90, edge: 26, drag: 34
  };
  var last = {};
  var enabled = true;

  try {
    var saved = global.localStorage.getItem(KEY);
    if (saved !== null) enabled = saved === '1';
  } catch (e) { /* приватный режим — по умолчанию включено */ }

  /* Мост есть только в Android-сборке (window.ncAndroid.haptic). */
  H.supported = function () {
    return !!(global.ncAndroid && typeof global.ncAndroid.haptic === 'function');
  };

  H.isEnabled = function () { return enabled; };

  /* Один тактильный импульс. force — обойти антидребезг (для настройки). */
  H.play = function (kind, force) {
    if (!enabled || !H.supported()) return false;
    kind = kind || 'click';
    var now = Date.now();
    var gap = MIN[kind] || 34;
    if (!force && last[kind] && now - last[kind] < gap) return false;
    last[kind] = now;
    try {
      global.ncAndroid.haptic(kind);
      return true;
    } catch (e) {
      return false;
    }
  };

  /* Включение/выключение из настроек. При включении сразу даём «confirm»,
   * чтобы пользователь почувствовал, что именно он включил. */
  H.setEnabled = function (on) {
    enabled = !!on;
    try { global.localStorage.setItem(KEY, enabled ? '1' : '0'); } catch (e) { /* ignore */ }
    H.syncToggle();
    if (enabled) H.play('confirm', true);
    return enabled;
  };

  H.syncToggle = function () {
    var cb = global.document && global.document.getElementById('st-haptic');
    if (cb) cb.checked = enabled;
  };

  /* ---------- выбор вида отклика по элементу ---------- */
  function kindFor(el) {
    if (!el || !el.closest) return '';
    var explicit = el.getAttribute && el.getAttribute('data-haptic');
    if (explicit) return explicit;
    /* порядок важен: сначала специализированные контейнеры */
    if (el.closest('input[type="checkbox"], input[type="radio"], [role="switch"]')) return 'toggle';
    if (el.closest('#btn-new-note')) return 'click';
    if (el.closest('.splitter')) return 'edge';
    if (el.closest('.fmt-bar, .graph-toolbar, .sheet-tools')) return 'tick';
    if (el.closest('#sidebar nav button, #btn-lock, .folder-item, .tag-item, .chip-btn, ' +
                  '.note-card, .gr-item, .neighbor')) return 'tick';
    if (el.closest('.tbl-cell')) return 'tick';
    if (el.closest('.ctx-menu, .fmt-ctx, .modal')) return 'click';
    if (el.closest('button')) return 'click';
    return '';
  }

  function onPointerDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    var kind = kindFor(e.target);
    if (kind) H.play(kind);
  }

  /* клавиатура/программное переключение чекбоксов не даёт pointerdown */
  function onChange(e) {
    var t = e.target;
    if (t && t.matches && t.matches('input[type="checkbox"], input[type="radio"], [role="switch"]')) {
      H.play('toggle');
    }
  }

  /* ячейки таблиц: отклик на фокус, чтобы «шаг» по сетке ощущался */
  function onFocusIn(e) {
    var t = e.target;
    if (t && t.classList && t.classList.contains('tbl-cell')) H.play('tick');
  }

  /* Тосты: успех — confirm, ошибка — reject (нейтральные не вибрируют). */
  function attachToast() {
    var App = global.App;
    if (!App || typeof App.toast !== 'function' || App.toast.__ncHaptic) return;
    var orig = App.toast;
    var wrapped = function (msg, kind) {
      var el = orig.apply(this, arguments);
      if (kind === 'err') H.play('reject');
      else if (kind === 'ok') H.play('confirm');
      return el;
    };
    wrapped.__ncHaptic = true;
    App.toast = wrapped;
  }

  H.init = function () {
    H.syncToggle();
    var doc = global.document;
    if (doc && !H._bound) {
      H._bound = true;
      doc.addEventListener('pointerdown', onPointerDown, true);
      doc.addEventListener('change', onChange, true);
      doc.addEventListener('focusin', onFocusIn, true);
    }
    attachToast();
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
