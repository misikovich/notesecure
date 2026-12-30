/* NoteClean UI — filedrop.js: перетаскивание файлов во всех разделах.
 *
 * Картинку можно не только вставить из буфера или выбрать в тулбаре
 * заметки, но и перетащить файл из Проводника (или другого окна) в любой
 * раздел приложения:
 *   - Заметки: изображение над открытым редактором вставляется в заметку
 *     в точку drop (как вставка из буфера); изображение над списком/папками
 *     (и в любом другом разделе) создаёт новую заметку с этим фото;
 *     TXT / MD / DOCX импортируются как заметки;
 *   - Таблицы: XLSX / XLS / CSV / TSV импортируются как таблицы; диапазон
 *     ячеек, перетащенный из Excel, вставляется в сетку (как Ctrl+V);
 *   - Настройки: vault.nce — восстановление копии, .ncdata / .json — импорт
 *     данных;
 *   - Паутина, Цепочки, Синхронизация: изображение создаёт заметку с фото.
 * Во время перетаскивания раздел подсвечивается и показывает подсказку,
 * что произойдёт при отпускании; неподходящие файлы не вставляются, а
 * показывают тост. Брошенный мимо файл не уводит WebView на file:// —
 * это гасит общий перехват в app.js. */
(function (global) {
  'use strict';
  var NC = global.NC = global.NC || {};

  var HINT = {
    insertImage: 'Отпустите, чтобы вставить изображение',
    newNoteImage: 'Отпустите, чтобы создать заметку с изображением',
    importNotes: 'Отпустите, чтобы импортировать заметки',
    importSheet: 'Отпустите, чтобы импортировать таблицу',
    importVault: 'Отпустите, чтобы импортировать хранилище',
    importData: 'Отпустите, чтобы импортировать данные',
    files: 'Отпустите, чтобы добавить файлы',
    cells: 'Отпустите, чтобы вставить ячейки',
    badNotes: 'Сюда можно перетащить изображения, TXT, MD или DOCX',
    badSheets: 'Сюда можно перетащить таблицы (XLSX, XLS, CSV, TSV) или изображение',
    badImages: 'Сюда можно перетащить только изображения',
    badSettings: 'Сюда можно перетащить изображение, vault.nce или .ncdata'
  };

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var inited = false;

  function $(id) { return document.getElementById(id); }
  function app() { return global.App; }

  function extOf(name) {
    var m = /\.([A-Za-z0-9]+)\s*$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }

  /* вид файла для маршрутизации: image | note | sheet | vault | data | other */
  function kindOfFile(f) {
    if (!f) return 'other';
    var A = app();
    if (A && A.isImageFile && A.isImageFile(f)) return 'image';
    var ext = extOf(f.name), mt = String(f.type || '').toLowerCase();
    if (ext === 'nce') return 'vault';
    if (ext === 'ncdata') return 'data';
    if (ext === 'docx' || ext === 'txt' || ext === 'text' || ext === 'md' ||
        ext === 'markdown' || ext === 'log') return 'note';
    if (/wordprocessingml/.test(mt)) return 'note';
    if (ext === 'xlsx' || ext === 'xlsm' || ext === 'xls' || ext === 'csv' || ext === 'tsv') return 'sheet';
    if (/spreadsheetml|ms-excel|tab-separated-values/.test(mt) || /(^|\/)csv$/.test(mt)) return 'sheet';
    if (/^text\//.test(mt)) return 'note';
    if (mt === 'application/json' || ext === 'json') return 'data';
    return 'other';
  }

  /* то же по одному mime: на dragover имён файлов ещё может не быть */
  function kindOfMime(mt) {
    var t = String(mt || '').toLowerCase();
    if (!t || t === 'application/octet-stream') return 'unknown';
    if (/^image\//.test(t)) return 'image';
    if (/wordprocessingml/.test(t)) return 'note';
    if (/spreadsheetml|ms-excel|tab-separated-values|(^|\/)csv$/.test(t)) return 'sheet';
    if (/^text\//.test(t)) return 'note';
    if (t === 'application/json') return 'data';
    return 'other';
  }

  /* файлы в dataTransfer: null — это не перетаскивание файлов; иначе
   * { total, kinds } — сколько файлов и сколько каких по mime */
  function fileInfo(e) {
    var dt = e.dataTransfer;
    if (!dt || !dt.types || Array.prototype.indexOf.call(dt.types, 'Files') < 0) return null;
    var info = { total: 0, kinds: {} };
    var items = dt.items || [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || it.kind !== 'file') continue;
      info.total++;
      var k = kindOfMime(it.type);
      /* имя файла точнее mime: Проводник часто отдаёт пустой type или
       * octet-stream (особенно для .nce, .ncdata, .csv) */
      try {
        var f = it.getAsFile && it.getAsFile();
        if (f && f.name) k = kindOfFile(f);
      } catch (err) { /* защищённый режим — остаёмся по mime */ }
      info.kinds[k] = (info.kinds[k] || 0) + 1;
    }
    return info;
  }

  function singleKind(info) {
    if (!info || !info.total) return 'unknown';
    var ks = Object.keys(info.kinds);
    return ks.length === 1 ? ks[0] : 'mixed';
  }

  /* подсказка для зоны приёма (target: editor | notes | sheets | settings |
   * graph | chains | sync) и вида перетаскиваемых файлов */
  function hintFor(target, info) {
    var k = singleKind(info);
    if (target === 'cells') return HINT.cells;
    if (target === 'editor') {
      if (k === 'note') return HINT.importNotes;
      if (k === 'mixed') return HINT.files;
      if (k === 'image' || k === 'unknown') return HINT.insertImage;
      return HINT.badNotes;
    }
    if (target === 'notes') {
      if (k === 'note') return HINT.importNotes;
      if (k === 'image') return HINT.newNoteImage;
      if (k === 'unknown' || k === 'mixed') return HINT.files;
      return HINT.badNotes;
    }
    if (target === 'sheets') {
      if (k === 'sheet') return HINT.importSheet;
      if (k === 'image') return HINT.newNoteImage;
      if (k === 'unknown' || k === 'mixed') return HINT.files;
      return HINT.badSheets;
    }
    if (target === 'settings') {
      if (k === 'vault') return HINT.importVault;
      if (k === 'data') return HINT.importData;
      if (k === 'image') return HINT.newNoteImage;
      if (k === 'unknown' || k === 'mixed') return HINT.files;
      return HINT.badSettings;
    }
    /* graph, chains, sync: принимают только изображения (новая заметка с фото) */
    if (k === 'image' || k === 'unknown') return HINT.newNoteImage;
    if (info && info.kinds && info.kinds.image) return HINT.newNoteImage;
    return HINT.badImages;
  }

  /* позиция в textarea под точкой drop (Chromium/WebView2 отдаёт её через
   * caretPositionFromPoint); вне textarea — null, тогда вставка по каретке */
  function dropOffset(x, y) {
    var ta = $('note-body');
    if (!ta || typeof x !== 'number' || typeof y !== 'number') return null;
    var r = ta.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    var pos = null;
    try {
      var cp = document.caretPositionFromPoint ? document.caretPositionFromPoint(x, y) : null;
      if (cp && cp.offsetNode === ta) pos = cp.offset;
      else if (document.caretRangeFromPoint) {
        var cr = document.caretRangeFromPoint(x, y);
        if (cr && cr.startContainer === ta) pos = cr.startOffset;
      }
    } catch (err) { pos = null; }
    if (typeof pos !== 'number' || !isFinite(pos)) return null;
    return Math.max(0, Math.min(Math.floor(pos), ta.value.length));
  }

  /* подсказка поверх раздела: та же плашка .note-drop, что и у редактора */
  function makeHint(view, id) {
    var h = document.createElement('div');
    h.className = 'note-drop hidden';
    h.id = id;
    h.setAttribute('aria-hidden', 'true');
    var svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('class', 'btn-ico');
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', '#ico-image');
    svg.appendChild(use);
    var sp = document.createElement('span');
    h.appendChild(svg);
    h.appendChild(sp);
    view.appendChild(h);
    return h;
  }

  function splitFiles(files) {
    var g = { image: [], note: [], sheet: [], vault: [], data: [], other: [] };
    for (var i = 0; i < files.length; i++) g[kindOfFile(files[i])].push(files[i]);
    return g;
  }

  function noteFromImages(images) {
    var A = app();
    if (!A || !A.createNoteWithImages) return;
    var p = A.createNoteWithImages(images);
    if (p && typeof p.then === 'function') {
      p.then(function (n) { if (n) A.toast('Создана заметка с изображением', 'ok'); });
    }
  }

  function handleFiles(target, files, e) {
    var A = app();
    if (!A || !A.store) return;
    var g = splitFiles(files), bad = '';
    if (target === 'editor') {
      if (g.image.length) A.insertImageFiles(g.image, dropOffset(e.clientX, e.clientY));
      if (g.note.length) A.importNoteFiles(g.note);
      if (g.sheet.length || g.vault.length || g.data.length || g.other.length) bad = HINT.badNotes;
    } else if (target === 'notes') {
      if (g.image.length) noteFromImages(g.image);
      if (g.note.length) A.importNoteFiles(g.note);
      if (g.sheet.length || g.vault.length || g.data.length || g.other.length) bad = HINT.badNotes;
    } else if (target === 'sheets') {
      if (g.sheet.length) A.importSheetFiles(g.sheet);
      if (g.image.length) noteFromImages(g.image);
      if (g.note.length || g.vault.length || g.data.length || g.other.length) bad = HINT.badSheets;
    } else if (target === 'settings') {
      if (g.image.length) noteFromImages(g.image);
      if (g.vault.length && A.importVaultFile) A.importVaultFile(g.vault[0]);
      if (g.data.length && A.importDataFile) {
        g.data.reduce(function (p, f) {
          return p.then(function () { return A.importDataFile(f); });
        }, Promise.resolve());
      }
      if (g.note.length || g.sheet.length || g.other.length) bad = HINT.badSettings;
    } else {
      if (g.image.length) noteFromImages(g.image);
      if (g.note.length || g.sheet.length || g.vault.length || g.data.length || g.other.length) bad = HINT.badImages;
    }
    if (bad) A.toast(bad);
  }

  function setupZone(name) {
    var view = $('view-' + name);
    if (!view) return;
    var hint = makeHint(view, name === 'notes' ? 'view-drop-notes' : 'view-drop-' + name);
    var hintText = hint.querySelector('span');
    var editorHint = name === 'notes' ? $('editor-drop') : null;
    var editorText = editorHint ? editorHint.querySelector('span') : null;
    var editorPane = name === 'notes' ? view.querySelector('.notes-editor') : null;
    var depth = 0;

    function editorOpen() {
      var ed = $('editor');
      return !!(app() && app().store && ed && !ed.classList.contains('hidden'));
    }
    function targetOf(e) {
      if (name !== 'notes') return name;
      var t = e.target;
      if (editorOpen() && t && t.closest && t.closest('.notes-editor')) return 'editor';
      return 'notes';
    }
    function hide() {
      depth = 0;
      view.classList.remove('drop-active');
      hint.classList.add('hidden');
      if (editorPane) editorPane.classList.remove('drop-active');
      if (editorHint) editorHint.classList.add('hidden');
    }
    function show(target, text) {
      if (target === 'editor' && editorHint) {
        view.classList.remove('drop-active');
        hint.classList.add('hidden');
        editorPane.classList.add('drop-active');
        editorText.textContent = text;
        editorHint.classList.remove('hidden');
      } else {
        if (editorPane) editorPane.classList.remove('drop-active');
        if (editorHint) editorHint.classList.add('hidden');
        view.classList.add('drop-active');
        hintText.textContent = text;
        hint.classList.remove('hidden');
      }
    }
    /* диапазон ячеек из Excel: ячейка под курсором в открытой таблице */
    function sheetCell(e) {
      if (name !== 'sheets') return null;
      var t = e.target;
      return (t && t.closest && t.closest('#sheet-grid .tbl-cell')) || null;
    }
    function isTextDrag(e) {
      var dt = e.dataTransfer;
      if (!dt || !dt.types) return false;
      var types = Array.prototype.map.call(dt.types, function (x) { return String(x).toLowerCase(); });
      return types.indexOf('text/plain') >= 0 || types.indexOf('text/html') >= 0;
    }

    view.addEventListener('dragenter', function (e) {
      var info = fileInfo(e);
      if (info) {
        if (!app() || !app().store) return;
        e.preventDefault();
        depth++;
        var target = targetOf(e);
        show(target, hintFor(target, info));
        return;
      }
      if (sheetCell(e) && isTextDrag(e)) {
        e.preventDefault();
        depth++;
        show('cells', HINT.cells);
      }
    });
    view.addEventListener('dragover', function (e) {
      var info = fileInfo(e);
      if (info) {
        if (!app() || !app().store) return;
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        var target = targetOf(e);
        show(target, hintFor(target, info));
        return;
      }
      if (name === 'sheets' && isTextDrag(e)) {
        if (sheetCell(e)) {
          e.preventDefault();
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
          show('cells', HINT.cells);
        } else if (depth > 0) {
          /* текст увели с сетки на список таблиц — подсказка не нужна */
          hide();
        }
      }
    });
    view.addEventListener('dragleave', function (e) {
      if (!fileInfo(e) && !(name === 'sheets' && isTextDrag(e))) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) hide();
    });
    view.addEventListener('drop', function (e) {
      var info = fileInfo(e);
      if (info) {
        if (!app() || !app().store) return;
        e.preventDefault();
        var target = targetOf(e);
        hide();
        var files = Array.prototype.slice.call((e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length) handleFiles(target, files, e);
        return;
      }
      if (name === 'sheets' && isTextDrag(e)) {
        var cell = sheetCell(e);
        var text = cell ? (e.dataTransfer.getData('text/plain') || '') : '';
        var t = e.target;
        var editable = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || (t.isContentEditable === true));
        if (cell && text) {
          if (app().pasteSheetText && app().pasteSheetText(cell, text)) e.preventDefault();
        } else if (!editable) {
          /* текст мимо ячейки не должен уводить WebView на поиск/URL */
          e.preventDefault();
        }
        hide();
      }
    });
  }

  function init() {
    if (inited) return;
    inited = true;
    setupZone('notes');
    setupZone('sheets');
    setupZone('graph');
    setupZone('chains');
    setupZone('sync');
    setupZone('settings');
  }

  NC.filedrop = { init: init, hintFor: hintFor, kindOfFile: kindOfFile };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})(typeof globalThis !== 'undefined' ? globalThis : this);
