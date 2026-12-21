/* NoteClean UI — theme.js (2.3: переключатель дизайна интерфейса)
 *
 * Три дизайна интерфейса (переключатель — Настройки → Внешний вид →
 * «Дизайн интерфейса», #st-design):
 *   ink     — NoteClean 2 · Ink: исходный дизайн 2.x (графит + коралл #F26B4F,
 *             IBM Plex) — по умолчанию, ничего не переопределяет;
 *   m3      — Material 3 · Pixel: базовая тёмная схема Material 3 (Material You,
 *             seed #6750A4) — лавандовый акцент #D0BCFF с #381E72 на нём,
 *             поверхности #141218–#36343B, скругления 12–28 px, кнопки-пилюли;
 *   classic — Office · классический (наш дизайн до 1.3.0): тёмная тема
 *             Fluent/Office — фон #1F1F1F, акцент #0F6CBD и #60CDFF,
 *             скругления 4 px, Segoe UI.
 *
 * Сами переопределения цветов/радиусов — в design.css (подключается после
 * app.css и android.css). Настройка ЛОКАЛЬНАЯ (localStorage nc.design):
 * в профиль не пишется и не синхронизируется.
 * Скрипт подключён в <head> до body: сохранённый дизайн ставится атрибутом
 * data-design на <html> до первой отрисовки, без мигания. */

(function (global) {
  'use strict';
  var NC = global.NC || (global.NC = {});
  var T = (NC.theme = {});
  var KEY = 'nc.design';
  var MODES = ['ink', 'm3', 'classic'];
  var current = 'ink';

  function norm(mode) { return MODES.indexOf(mode) >= 0 ? mode : 'ink'; }

  var LABELS = {
    ink: {
      short: 'NoteClean 2 · Ink',
      note: 'NoteClean 2 · Ink: исходный дизайн 2.x — графит с коралловым акцентом #F26B4F, шрифт IBM Plex.'
    },
    m3: {
      short: 'Material 3 · Pixel',
      note: 'Material 3 (Google Pixel): базовая тёмная палитра Material You — лавандовый акцент #D0BCFF, тёмные поверхности #141218–#36343B, скругления 12–28 px, кнопки-пилюли.'
    },
    classic: {
      short: 'Office · классический',
      note: 'Office (классический), дизайн до 1.3.0: тёмная тема Fluent/Office, фон #1F1F1F, акцент #0F6CBD и #60CDFF, скругления 4 px.'
    }
  };

  try {
    var saved = global.localStorage.getItem(KEY);
    if (saved) current = norm(saved);
  } catch (e) { /* приватный режим — Ink */ }

  T.OPTIONS = MODES;
  T.current = function () { return current; };
  T.label = function (mode) { return LABELS[norm(mode || current)].short; };
  T.note = function (mode) { return LABELS[norm(mode || current)].note; };
  T.isOurs = function (mode) { var v = norm(mode || current); return v === 'm3' || v === 'classic'; };

  /* Привести DOM к текущему дизайну: data-design на <html> и <body>,
   * значение селекта #st-design, подпись #st-design-note. */
  T.sync = function () {
    var doc = global.document;
    if (!doc) return current;
    if (doc.documentElement) doc.documentElement.setAttribute('data-design', current);
    if (doc.body) doc.body.setAttribute('data-design', current);
    var sel = doc.getElementById('st-design');
    if (sel) sel.value = current;
    var note = doc.getElementById('st-design-note');
    if (note) note.textContent = T.note(current);
    return current;
  };

  /* Переключить дизайн. opts.persist === false — не писать в localStorage. */
  T.apply = function (mode, opts) {
    current = norm(mode);
    if (!opts || opts.persist !== false) {
      try { global.localStorage.setItem(KEY, current); } catch (e) { /* ignore */ }
    }
    T.sync();
    /* паутина читает палитру из CSS — перерисовываем канвас */
    try { if (NC.graph && NC.graph.redraw) NC.graph.redraw(); } catch (e) { /* ignore */ }
    /* Android: системные полосы и Material You пересчитывают цвета */
    try { if (NC.m3 && NC.m3.applyPalette) NC.m3.applyPalette(); } catch (e) { /* ignore */ }
    return current;
  };

  T.init = function () { T.sync(); return current; };

  /* Раннее применение: атрибут на <html> уже в <head> (до отрисовки body). */
  T.sync();
  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', function () { T.init(); });
    } else T.init();
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
