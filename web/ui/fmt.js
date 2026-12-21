/* NoteClean UI — fmt.js
 * Форматирование текста заметки (запрос №4): операции над выделением
 * в <textarea> через Markdown-маркеры, которые понимает md.js:
 *   **жирный**, *курсив*, __подчёркнутый__, ~~зачёркнутый~~, `код`,
 *   [текст](ссылка), ### заголовок, - список, 1. нумерованный, > цитата.
 * Операции линейные (heading/ul/ol/quote) работают и без выделения —
 * по строке под курсором; обёртки — только при непустом выделении.
 * После изменения диспатчится событие 'input', чтобы включился
 * обычный цикл автосохранения заметки. */
(function (global) {
  'use strict';
  var NC = global.NC;
  var fmt = (NC.fmt = {});

  function done(ta, sel0, sel1) {
    ta.setSelectionRange(sel0, sel1);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
    ta.focus();
    return true;
  }

  /* обернуть выделение в маркеры */
  function wrap(ta, open, close) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s === e) return false;
    var v = ta.value;
    ta.value = v.slice(0, s) + open + v.slice(s, e) + close + v.slice(e);
    return done(ta, s + open.length, e + open.length);
  }

  /* префикс каждой строки блока (выделение или строка под курсором);
   * повторное применение снимает префикс */
  function prefix(ta, p) {
    var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    var ls = v.lastIndexOf('\n', s - 1) + 1;
    var le = v.indexOf('\n', e);
    if (le < 0) le = v.length;
    var lines = v.slice(ls, le).split('\n');
    var all = lines.every(function (l) { return l.indexOf(p) === 0; });
    var out = lines.map(function (l) { return all ? l.slice(p.length) : p + l; }).join('\n');
    ta.value = v.slice(0, ls) + out + v.slice(le);
    return done(ta, ls, ls + out.length);
  }

  /* нумерованный список: перенумеровывает строки блока с 1 */
  function numbered(ta) {
    var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    var ls = v.lastIndexOf('\n', s - 1) + 1;
    var le = v.indexOf('\n', e);
    if (le < 0) le = v.length;
    var lines = v.slice(ls, le).split('\n');
    var had = lines.every(function (l) { return /^\d+\. /.test(l); });
    var out = had
      ? lines.map(function (l) { return l.replace(/^\d+\. /, ''); }).join('\n')
      : lines.map(function (l, i) { return (i + 1) + '. ' + l.replace(/^\d+\. /, ''); }).join('\n');
    ta.value = v.slice(0, ls) + out + v.slice(le);
    return done(ta, ls, ls + out.length);
  }

  /* ссылка: [выделение]() — курсор внутрь скобок адреса */
  function link(ta) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s === e) return false;
    var v = ta.value;
    ta.value = v.slice(0, s) + '[' + v.slice(s, e) + ']()' + v.slice(e);
    return done(ta, e + 3, e + 3);
  }

  /* регистр: ПРОПИСНЫЕ ↔ строчные (как Shift+F3 в Word) */
  function toggleCase(ta) {
    var s = ta.selectionStart, e = ta.selectionEnd;
    if (s === e) return false;
    var v = ta.value, sel = v.slice(s, e);
    if (!/[a-zа-яё]/i.test(sel)) return false;
    var out = /[a-zа-яё]/.test(sel) ? sel.toUpperCase() : sel.toLowerCase();
    if (out === sel) return false;
    ta.value = v.slice(0, s) + out + v.slice(e);
    return done(ta, s, e);
  }

  /* снять форматирование: маркеры вокруг выделения + префиксы строк */
  function clear(ta) {
    var s = ta.selectionStart, e = ta.selectionEnd, v = ta.value;
    var ls = v.lastIndexOf('\n', s - 1) + 1;
    var le = v.indexOf('\n', e);
    if (le < 0) le = v.length;
    var block = v.slice(ls, le);
    var out = block
      .replace(/^#{1,6} /gm, '')
      .replace(/^> /gm, '')
      .replace(/^(-|\d+\.) /gm, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/==([^=]+)==/g, '$1')
      .replace(/~~([^~]+)~~/g, '$1')
      .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    if (out === block) return false;
    ta.value = v.slice(0, ls) + out + v.slice(le);
    return done(ta, ls, ls + out.length);
  }

  /* применить операцию; false — нечего форматировать */
  fmt.apply = function (ta, op) {
    if (!ta) return false;
    switch (op) {
      case 'bold': return wrap(ta, '**', '**');
      case 'italic': return wrap(ta, '*', '*');
      case 'underline': return wrap(ta, '__', '__');
      case 'strike': return wrap(ta, '~~', '~~');
      case 'highlight': return wrap(ta, '==', '==');
      case 'case': return toggleCase(ta);
      case 'code': return wrap(ta, '`', '`');
      case 'link': return link(ta);
      case 'heading': return prefix(ta, '### ');
      case 'ul': return prefix(ta, '- ');
      case 'ol': return numbered(ta);
      case 'quote': return prefix(ta, '> ');
      case 'clear': return clear(ta);
      default: return false;
    }
  };
  /* убранные из UI операции остаются доступными в API (запрос №14) */
  fmt.ul = function (ta) { return ta ? prefix(ta, '- ') : false; };
  fmt.ol = function (ta) { return ta ? numbered(ta) : false; };
  fmt.quote = function (ta) { return ta ? prefix(ta, '> ') : false; };
  fmt.code = function (ta) { return ta ? wrap(ta, '`', '`') : false; };
})(window);
